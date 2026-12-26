'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {compileFunction} = require('node:vm');
const {EventEmitter, getEventListeners} = require('node:events');
const {parseHostKey} = require('../ui/app/ssh-status.cjs');
const filename = require.resolve('../ui/app/ssh-discovery.cjs');
const load = compileFunction(fs.readFileSync(filename, 'utf8'),
  ['module', 'require', 'setTimeout', 'clearTimeout'], {filename});
const address = {host:'probe.example', port:22};
const bundle = '../vendor/ssh-hostkey/ssh2-probe.cjs';

// Exercise the public API and the actual lazy require path. Neither mock opens a socket.
function fixture({missing, tcpThrow, clientThrow, destroyThrow} = {}) {
  const f = {loads:0, timers:new Set(), socket:null, client:null};
  class Socket extends EventEmitter {
    constructor() { super(); f.socket = this; this.disposed = 0; }
    connect(options) { this.target = options; if (tcpThrow) throw tcpThrow instanceof Error ? tcpThrow : Error('private TCP detail'); }
    destroy() { this.disposed++; this.emit('error', Error('late socket error')); }
  }
  class Client extends EventEmitter {
    constructor() { super(); f.client = this; this.disposed = 0; }
    connect(options) { this.options = options; if (clientThrow) throw clientThrow instanceof Error ? clientThrow : Error('private client detail'); }
    destroy() { this.disposed++; this.emit('error', Error('late client error')); if (destroyThrow) throw Error('private cleanup detail'); }
  }
  const m = {exports:{}};
  load(m, name => {
    if (name === 'node:net') return {Socket, isIP:require('node:net').isIP};
    assert.equal(name, bundle); f.loads++;
    if (missing) throw Error('private bundle path');
    return {Client};
  }, (fn, ms) => {
    const timer = {fn, ms}; f.timers.add(timer); return timer;
  }, timer => f.timers.delete(timer));
  f.probe = m.exports.probeHostKey;
  f.connected = () => { f.socket.emit('connect'); return f.client.options; };
  f.disposed = (signal) => {
    assert.equal(f.socket.disposed, 1); assert.equal(f.client.disposed, 1);
    assert.equal(f.timers.size, 0);
    if (signal) assert.equal(getEventListeners(signal, 'abort').length, 0);
    for (const io of [f.socket, f.client]) {
      assert.deepEqual(io.eventNames(), ['error']);
      io.emit('error', Error('late error')); io.emit('close'); io.emit('end');
    }
  };
  return f;
}
function field(bytes) {
  const b = Buffer.from(bytes), length = Buffer.alloc(4);
  length.writeUInt32BE(b.length);
  return Buffer.concat([length, b]);
}
const key = (...fields) => Buffer.concat(fields.map(field));
const ed = key('ssh-ed25519', Buffer.alloc(32, 1));
const ec = key('ecdsa-sha2-nistp256', 'nistp256', Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 2)]));
const rsa = key('ssh-rsa', [1,0,1], Buffer.concat([Buffer.from([0]), Buffer.alloc(256, 128)]));

for (const [name, blob, addr, label] of [
  ['ssh-ed25519', ed, address, 'probe.example'],
  ['ecdsa-sha2-nistp256', ec, {host:'192.0.2.1',port:2200}, '[192.0.2.1]:2200'],
  ['ssh-rsa', rsa, {host:'2001:db8::1',port:2222}, '[2001:db8::1]:2222'],
]) test(name+' discovery returns one parseable row and rejects the handshake', async () => {
  const f = fixture(), ac = new AbortController();
  assert.equal(f.loads, 0);
  const job = f.probe({...addr, user:'must-not-forward', agent:'unused', password:'unused', privateKey:'unused'}, ac.signal);
  assert.equal(f.loads, 1); assert.deepEqual(f.socket.target, addr);
  const opts = f.connected();
  assert.equal(opts.sock, f.socket); assert.equal(opts.username, 'hostkey-probe');
  assert.deepEqual(opts.authHandler, []);
  assert.deepEqual(Object.keys(opts).sort(), ['algorithms','authHandler','host','hostVerifier','port','readyTimeout','sock','username']);
  assert.deepEqual(opts.algorithms, {serverHostKey:['ssh-ed25519','ecdsa-sha2-nistp256','rsa-sha2-512','rsa-sha2-256']});
  assert.equal(opts.hostVerifier(blob), false);
  // ssh2 reports our rejection on its error channel. It must not erase the observed key.
  f.client.emit('error', Error('host key rejected')); f.socket.emit('end');
  assert.equal(opts.hostVerifier(ed), false);
  const row = await job;
  assert.equal(row, label+' '+name+' '+blob.toString('base64'));
  assert.equal(parseHostKey(row).algorithm, name); f.disposed(ac.signal);
});
test('rejects malformed, oversized and unsupported public blobs, always returning false', async () => {
  const broken = Buffer.from(ed); broken.writeUInt32BE(0xffffffff, 4+'ssh-ed25519'.length);
  const alias = Buffer.from(ed); alias[4] |= 0x80;
  for (const blob of [null, ed.toString('base64'), Buffer.alloc(3073), Buffer.alloc(23), broken, alias,
    ed.subarray(0,-1), Buffer.concat([ed, Buffer.from([0])]), key('ssh-dss', Buffer.alloc(64)),
    key('rsa-sha2-256', [1,0,1], Buffer.alloc(64)), key('ecdsa-sha2-nistp256','nistp384',Buffer.alloc(65)),
    key('ecdsa-sha2-nistp256','nistp256',Buffer.alloc(65)), key('ssh-rsa',[0],Buffer.alloc(256,1)),
    key('ssh-rsa',[1,0,1],Buffer.alloc(256,255))]) {
    const f = fixture(), job = f.probe(address);
    assert.equal(f.connected().hostVerifier(blob), false);
    await assert.rejects(job, {message:'ssh_unreachable'}); f.disposed();
  }
});
test('bad addresses and pre-abort do not load the bundle or allocate a socket', async () => {
  const f = fixture();
  for (const addr of [null, {host:'',port:22}, {host:'a\nother',port:22}, {host:'*.example',port:22},
    {host:'x'.repeat(254),port:22}, {host:'a',port:0}, {host:'a',port:65536}, {host:'a',port:'22'}])
    await assert.rejects(f.probe(addr), {message:'ssh_address'});
  await assert.rejects(f.probe(address, AbortSignal.abort()), {message:'ssh_missing'});
  assert.equal(f.loads, 0); assert.equal(f.socket, null); assert.equal(f.timers.size, 0);
  const g = fixture({missing:true});
  await assert.rejects(g.probe(address), {message:'ssh_unavailable'}); assert.equal(g.socket, null);
});
for (const phase of ['tcp','handshake']) test('one deadline and abort each dispose a silent '+phase, async () => {
  for (const action of ['abort','timeout']) {
    const f = fixture(), ac = new AbortController(), job = f.probe(address, ac.signal);
    const [timer] = f.timers; assert.equal(timer.ms, 5000);
    const opts = phase === 'handshake' ? f.connected() : undefined;
    assert.deepEqual([...f.timers], [timer]);
    if (action === 'abort') ac.abort(); else timer.fn();
    f.socket.emit('connect'); if (opts) assert.equal(opts.hostVerifier(ed), false);
    await assert.rejects(job, {message:action === 'abort' ? 'ssh_missing' : 'ssh_timeout'});
    if (!opts) assert.equal(f.client.options, undefined);
    f.disposed(ac.signal);
  }
});
test('early end, close, errors, unexpected ready and excess traffic settle without further events', async () => {
  for (const [who, event] of [['socket','end'],['socket','close'],['client','end'],['client','close'],
    ['socket','error'],['client','error'],['client','ready'],['socket','data']]) {
    const f = fixture(), job = f.probe(address), opts = f.connected();
    if (event === 'data') {
      f.socket.emit('data', Buffer.alloc(192*1024)); f.socket.emit('data', Buffer.alloc(1));
    } else f[who].emit(event, Error('private transport detail'));
    assert.equal(opts.hostVerifier(ed), false);
    await assert.rejects(job, {message:event === 'data' ? 'ssh_output' : 'ssh_unreachable'}); f.disposed();
  }
});
test('synchronous transport and teardown failures cannot strand the socket or promise', async () => {
  for (const mode of ['tcpThrow','clientThrow','destroyThrow']) {
    const f = fixture({[mode]:true}), job = f.probe(address);
    if (mode !== 'tcpThrow') {
      const opts = f.connected();
      if (mode === 'destroyThrow') assert.equal(opts.hostVerifier(ed), false);
    }
    await assert.rejects(job, {message:'ssh_unreachable'}); f.disposed();
  }
});

test('preserves specific transport and negotiation codes even when followed by close', async () => {
  for (const [who, details, expected] of [
    ['socket', {code:'ECONNREFUSED'}, 'ssh_refused'], ['socket', {code:'ENOTFOUND'}, 'ssh_dns'],
    ['socket', {code:'EAI_AGAIN'}, 'ssh_dns'], ['socket', {code:'ETIMEDOUT'}, 'ssh_timeout'],
    ['client', {level:'client-socket',code:'ECONNREFUSED'}, 'ssh_refused'],
    ['client', {level:'handshake'}, 'ssh_negotiation'], ['client', {code:3}, 'ssh_negotiation'],
    ['client', {code:11}, 'ssh_unreachable'], ['socket', {code:'ENETUNREACH'}, 'ssh_unreachable'],
  ]) {
    const f = fixture(), job = f.probe(address);
    if (who === 'client') f.connected();
    // DISCONNECT_BY_APPLICATION descriptions are peer-controlled.
    const description = details.code === 11 ? 'Handshake failed: no matching key exchange algorithm' : 'private diagnostic';
    f[who].emit('error', Object.assign(Error(description), details));
    f.socket.emit('close'); f.client.emit('end');
    await assert.rejects(job, {message:expected}); f.disposed();
  }
  for (const [mode, details, expected] of [
    ['tcpThrow',{code:'ENOTFOUND'},'ssh_dns'], ['clientThrow',{level:'handshake'},'ssh_negotiation'],
  ]) {
    const f = fixture({[mode]:Object.assign(Error('private diagnostic'),details)}), job = f.probe(address);
    if (mode === 'clientThrow') f.connected();
    await assert.rejects(job, {message:expected}); f.disposed();
  }
});

// First, unencrypted SSH_MSG_KEXINIT from a server. The peer sends only its
// identification and algorithm lists. All error events come from the real Client.
function serverOffer(kex, hostKey) {
  const lists = [kex+',ext-info-s',hostKey,'aes128-ctr','aes128-ctr','hmac-sha2-256','hmac-sha2-256','none','none','',''];
  const payload = Buffer.concat([Buffer.from([20]),Buffer.alloc(16),...lists.map(field),Buffer.alloc(5)]);
  const padding = 4 + (8 - (5 + payload.length + 4) % 8) % 8;
  const header = Buffer.alloc(5);
  header.writeUInt32BE(1 + payload.length + padding); header[4] = padding;
  return Buffer.concat([Buffer.from('SSH-2.0-discovery_fixture\r\n'),header,payload,Buffer.alloc(padding)]);
}
for (const [name, kex, hostKey, mismatch] of [
  ['incompatible KEX', 'diffie-hellman-group1-sha1', 'ssh-ed25519', 'key exchange algorithm'],
  ['SHA1-only RSA host signature', 'ecdh-sha2-nistp256', 'ssh-rsa', 'host key format'],
]) test('bundled Client reports ssh_negotiation for '+name, async () => {
  const localRequire = require('node:module').createRequire(filename);
  const {Client} = localRequire(bundle);
  let wire, sshError;
  class Socket extends require('node:stream').Duplex {
    connect() { wire = this; queueMicrotask(() => { this.emit('connect'); this.push(serverOffer(kex, hostKey)); }); }
    _read() {}
    _write(_chunk, _encoding, callback) { callback(); }
  }
  class ObservedClient extends Client {
    constructor() { super(); this.once('error', err => { sshError = err; }); }
  }
  const m = {exports:{}};
  load(m, path => path === bundle ? {Client:ObservedClient}
    : path === 'node:net' ? {Socket,isIP:require('node:net').isIP} : localRequire(path), setTimeout, clearTimeout);
  await assert.rejects(m.exports.probeHostKey(address), {message:'ssh_negotiation'});
  assert.equal(sshError?.level, 'handshake');
  assert.equal(sshError.message, 'Handshake failed: no matching '+mismatch); // Generated locally by the pinned bundle.
  assert.equal(wire.destroyed, true);
});
