'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { EventEmitter, once } = require('node:events');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { DesktopHost } = require('../ui/app/desktop-host.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-test-desktop-'));
  const calls = [];
  const core = { child: Object.assign(new EventEmitter(), { pid: process.pid }),
    call: async (action, args) => { assert.equal(action, 'remote_desktop_host'); calls.push(args.ready); } };
  const host = new DesktopHost({ directory, core });
  t.after(async () => {
    await host.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { host, directory, calls, socket: path.join(directory, 'desktop.sock') };
}

test('unsupported session leaves readiness unset and existing files intact', async t => {
  const { host, socket, calls } = fixture(t);
  fs.writeFileSync(socket, 'marker');
  const type = process.env.XDG_SESSION_TYPE;
  try {
    process.env.XDG_SESSION_TYPE = 'wayland';
    assert.equal(await host.initialize(), false);
    await host.close();
    assert.deepEqual(calls, []);
    assert.equal(fs.readFileSync(socket, 'utf8'), 'marker');
  } finally {
    if (type === undefined) delete process.env.XDG_SESSION_TYPE;
    else process.env.XDG_SESSION_TYPE = type;
  }
});

test('only a refused, unchanged private socket is reclaimed after SIGKILL', {
  skip: process.platform !== 'linux', timeout: 6000,
}, async t => {
  const { host, socket } = fixture(t);
  const child = spawn(process.execPath, ['-e', `
    const fs = require('fs'), file = process.argv[1];
    require('net').createServer(c => c.destroy()).listen(file + '.tmp', () => {
      fs.chmodSync(file + '.tmp', 0o600);
      fs.linkSync(file + '.tmp', file);
      fs.unlinkSync(file + '.tmp');
      process.stdout.write('ready');
    });
  `, socket]);
  const exited = once(child, 'exit');
  try {
    await once(child.stdout, 'data');
    assert.equal(await host.reclaimSocket(), false);
    assert.ok(fs.lstatSync(socket).isSocket());
  } finally {
    child.kill('SIGKILL');
    await exited;
  }
  fs.chmodSync(socket, 0o660);
  assert.equal(await host.reclaimSocket(), false);
  fs.chmodSync(socket, 0o600);
  const pending = host.reclaimSocket();
  fs.renameSync(socket, socket + '.old');
  fs.writeFileSync(socket, 'keep', { mode: 0o600 });
  assert.equal(await pending, false);
  assert.equal(await host.reclaimSocket(), false);
  assert.equal(fs.readFileSync(socket, 'utf8'), 'keep');
  fs.unlinkSync(socket);
  fs.symlinkSync(socket + '.old', socket);
  assert.equal(await host.reclaimSocket(), false);
  fs.unlinkSync(socket);
  fs.renameSync(socket + '.old', socket);
  assert.equal(await host.reclaimSocket(), true);
  assert.equal(fs.existsSync(socket), false);
});

async function read(socket, bytes) {
  let result;
  while (!(result = socket.read(bytes))) {
    if (socket.destroyed || socket.readableEnded) throw Error('unexpected RFB disconnect');
    await once(socket, 'readable');
  }
  return result;
}

// Explicit opt-in only. Verify that the display belongs to the temporary Xvfb before drawing.
test('isolated Xvfb frame, private client identity and teardown', {
  skip: !process.env.NOTCH_TEST_XVFB_ROOT, timeout: 18000,
}, async t => {
  const root = process.env.NOTCH_TEST_XVFB_ROOT;
  const display = process.env.DISPLAY;
  assert.match(root, /^\/tmp\/candidate-test-xhost-[\w-]+$/);
  assert.match(display, /^:[23]\d{4}$/);
  assert.equal(path.dirname(process.env.XAUTHORITY), root);
  const pid = Number(fs.readFileSync('/tmp/.X' + display.slice(1) + '-lock', 'utf8'));
  assert.equal(fs.realpathSync('/proc/' + pid + '/exe'), root + '/tmp/usr/bin/Xvfb');
  const { host, socket, calls } = fixture(t);
  execFileSync('/usr/bin/xsetroot', ['-solid', '#2468ac']);
  assert.equal(await host.initialize(), true);
  assert.equal(await host.initialize(), true);
  assert.equal(fs.statSync(socket).mode & 0o777, 0o600);
  assert.deepEqual(calls, [true]);
  const denied = spawn(process.execPath, ['-e',
    "const s=require('net').connect(process.argv[1]);s.on('data',()=>process.exit(1));s.on('error',()=>{});",
    socket], { stdio: 'ignore' });
  assert.equal((await once(denied, 'exit'))[0], 0);
  if (host.active) await host.active.ended;
  const client = net.connect(socket);
  t.after(() => client.destroy());
  const banner = await read(client, 12);
  assert.equal(banner.toString(), 'RFB 003.008\n');
  const first = host.active;
  const extra = net.connect(socket);
  extra.resume();
  await once(extra, 'close');
  assert.equal(host.active, first);
  client.write(banner);
  const count = (await read(client, 1))[0];
  assert.equal(count, 1);
  assert.equal((await read(client, count))[0], 1);
  client.write(Buffer.from([1]));
  assert.equal((await read(client, 4)).readUInt32BE(), 0);
  client.write(Buffer.from([1]));
  const init = await read(client, 24);
  assert.equal(init.readUInt16BE(0), 320);
  assert.equal(init.readUInt16BE(2), 240);
  if (init.readUInt32BE(20)) await read(client, init.readUInt32BE(20));
  client.write(Buffer.from([0,0,0,0,32,24,0,1,0,255,0,255,0,255,16,8,0,0,0,0]));
  client.write(Buffer.from([2,0,0,1,0,0,0,0,3,0,0,0,0,0,0,32,0,32]));
  assert.equal((await read(client, 4))[0], 0);
  const rect = await read(client, 12);
  assert.equal(rect.readInt32BE(8), 0);
  const pixels = await read(client, rect.readUInt16BE(4) * rect.readUInt16BE(6) * 4);
  assert.ok(pixels.includes(Buffer.from([0xac,0x68,0x24])));
  client.write(Buffer.from([5,0,0,41,0,52]));
  await delay(250);
  assert.match(execFileSync('/usr/bin/xdotool', ['getmouselocation'], { encoding: 'utf8' }), /x:41 y:52/);
  const childRoot = '/proc/' + first.child.pid;
  const fds = fs.readdirSync(childRoot + '/fd').map(n => fs.readlinkSync(childRoot + '/fd/' + n));
  for (const type of ['tcp', 'tcp6', 'udp', 'udp6']) {
    const table = fs.readFileSync(childRoot + '/net/' + type, 'utf8').trim().split('\n').slice(1);
    for (const row of table) assert.ok(!fds.includes('socket:[' + row.trim().split(/\s+/)[9] + ']'));
  }
  client.destroy();
  await first.ended;
  assert.equal(host.active, null);
  const second = net.connect(socket);
  t.after(() => second.destroy());
  assert.deepEqual(await read(second, 12), banner);
  await host.close();
  await host.close();
  assert.equal(host.active, null);
  assert.equal(fs.existsSync(socket), false);
  assert.deepEqual(calls, [true, false]);
});
