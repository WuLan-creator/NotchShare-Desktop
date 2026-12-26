'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const {Resolver} = require('node:dns').promises;
const {once} = require('node:events');
const {setImmediate:turn} = require('node:timers/promises');
const {MonitorSources} = require('../ui/app/monitor-sources.cjs');
const {readSnapshot} = require('../ui/app/monitor-transport.cjs');
const {RESOURCE} = require('../ui/app/monitor-contract.cjs');

const connection = (transport = 'json', endpoint = 'https://publisher.example/status') =>
  ({schema:'notchshare.connection.v1', transport, endpoint});
const base = 'http://127.0.0.1:47661/notchshare-demo/';
const demo = transport => connection(transport, base + (transport === 'mcp' ? 'mcp' : 'status.json'));
const sample = (ids = ['queue'], time = Date.now()) => ({schema:'notchshare.monitor.v1', title:'Queue',
  observed_at:new Date(time).toISOString(), ttl_seconds:15, items:ids.map(id => ({id, label:id, state:'ok'}))});
const code = message => ({name:'Error', message});
const secret = 'readonly.example_v1-fixture';
function storage() {
  const key = crypto.randomBytes(32);
  return {isEncryptionAvailable:() => true, getSelectedStorageBackend:() => 'gnome_libsecret',
    encryptString(s) {
      const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const bytes = Buffer.concat([c.update(s, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), bytes]);
    },
    decryptString(b) {
      const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0,12));
      d.setAuthTag(b.subarray(12,28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString();
    }};
}
function fixture(t, options = {}) {
  const root = fs.realpathSync(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(root, 'monitor-core-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(dir)), root);
    assert.ok(path.basename(dir).startsWith('monitor-core-'));
    fs.rmSync(dir, {recursive:true});
  });
  const opts = {directory:dir, storage:storage(), transport:async () => sample(), ...options};
  const manager = () => {
    const m = new MonitorSources(opts);
    t.after(() => m.close());
    return m;
  };
  return {dir, opts, manager, m:manager(), file:path.join(dir,'monitor-sources.json')};
}
async function added(m, c = connection(), token = '', ids) {
  await m.preview(c, token);
  assert.equal(await m.add(c, token, ids), true);
  return m.view().sources.find(s => s.endpoint === c.endpoint).id;
}

test('preview grants one short-lived receipt bound to title, endpoint, transport and bearer', async t => {
  const {m, dir} = fixture(t);
  t.mock.timers.enable({apis:['Date'], now:Date.now()});
  const c = connection();
  await assert.rejects(m.add(c, secret), code('preview_required'));
  await m.preview(c, secret);
  assert.deepEqual(fs.readdirSync(dir), []);
  for (const [other, token] of [[{...c,title:'other'},secret],[{...c,endpoint:c.endpoint+'/alt'},secret],
    [{...c,transport:'mcp'},secret],[c,'']]) await assert.rejects(m.add(other, token), code('preview_required'));
  t.mock.timers.tick(120000);
  await assert.rejects(m.add(c, secret), code('preview_required'));
  assert.deepEqual(m.view(), {sources:[]});
});

test('add reads and validates again, rejects changed selection and leaves disk untouched on failure', async t => {
  let next = sample(), calls = 0;
  const {m,dir} = fixture(t, {transport:async () => { calls++; return next; }});
  const c = connection();
  await m.preview(c);
  next = {...next, schema:'wrong'};
  await assert.rejects(m.add(c), code('invalid_snapshot'));
  assert.equal(calls, 2);
  await assert.rejects(m.add(c), code('preview_required'));
  next = sample();
  await m.preview(c);
  next = sample([]);
  await assert.rejects(m.add(c, '', ['queue']), code('invalid_selection'));
  assert.deepEqual(fs.readdirSync(dir), []);
  next = sample(['queue','metric']);
  await m.preview(c);
  await assert.rejects(m.add(c, '', ['unseen']), code('invalid_selection'));
  await m.add(c, '', []);
  assert.deepEqual(m.view().sources[0].selected, []);
});

test('returns detached views, preserves explicit none and default all, last good observation and TTL', async t => {
  let now = Date.now(), doc = sample(['a','b'], now), error;
  t.mock.timers.enable({apis:['Date'], now});
  const {m,manager} = fixture(t, {transport:async () => { if (error) throw Error(error); return doc; }});
  const id = await added(m);
  const view = () => m.view().sources[0];
  assert.deepEqual(view().selected, ['a','b']);
  view().snapshot.items[0].label = 'overwritten';
  assert.equal(view().snapshot.items[0].label, 'a');
  t.mock.timers.tick(15000);
  assert.equal(view().stale, true);
  doc = sample(['c','b'], Date.now());
  await m.refresh(id);
  assert.deepEqual(view().selected, ['c','b']);
  assert.equal(view().stale, false);
  m.select(id, []);
  assert.deepEqual(view().selected, []);
  for (const bad of [null,['a'],['b','b']]) assert.throws(() => m.select(id, bad), code('invalid_selection'));
  doc = sample(['old'], now);
  await assert.rejects(m.refresh(id), code('invalid_snapshot'));
  assert.deepEqual(view().snapshot.items.map(i => i.id), ['c','b']);
  error = secret;
  await assert.rejects(m.refresh(id), code('network'));
  assert.equal(view().error,'network');
  assert.equal(JSON.stringify(view()).includes(secret), false);
  m.close();
  const reloaded = manager();
  assert.deepEqual(reloaded.view().sources[0].selected, []);
  reloaded.remove(id);
  assert.deepEqual(manager().view(), {sources:[]});
});

test('bearer is bound to the exact source, encrypted at rest and excluded from all view fields', async t => {
  const seen = [], {m,manager,file} = fixture(t,{transport:async (_c, token) => { seen.push(token); return sample(); }});
  const id = await added(m, connection(), secret);
  assert.deepEqual(seen,[secret,secret]);
  assert.ok(!fs.readFileSync(file,'utf8').includes(secret));
  assert.deepEqual(Object.keys(m.view().sources[0]).sort(),
    ['id','title','endpoint','transport','selected','snapshot','error','stale','checking'].sort());
  assert.ok(!JSON.stringify(m.view()).includes(secret));
  m.close();
  const r = manager();
  await r.refresh(id);
  assert.deepEqual(seen,[secret,secret,secret]);
  r.close();
  const doc = JSON.parse(fs.readFileSync(file));
  doc.sources[0].connection.endpoint = 'https://another.example/status';
  fs.writeFileSync(file, JSON.stringify(doc));
  const changed = manager();
  await assert.rejects(changed.refresh(id), code('credential_locked'));
  assert.equal(seen.length, 3);
});

test('refuses insecure token storage, malformed credentials and reflected secrets before delivery', async t => {
  const c = connection();
  for (const s of [undefined, {isEncryptionAvailable:() => false}, {...storage(),getSelectedStorageBackend:() => 'basic_text'}]) {
    const {m} = fixture(t, {storage:s, transport:async () => assert.fail('must not send')});
    await assert.rejects(m.preview(c,secret), code('credential_locked'));
  }
  const {m,dir} = fixture(t, {transport:async () => ({...sample(),items:[{id:'ok',label:'ok',state:'ok',detail:'Bearer '+secret}]})});
  await assert.rejects(m.preview(c, secret), code('invalid_snapshot'));
  await assert.rejects(m.preview(c, secret+'\r\nX: no'), code('invalid_token'));
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('local reference provider works offline for both exact paths and rejects credentials or aliases', async t => {
  let reads = 0;
  const {m} = fixture(t, {isOnline:() => false, transport:async () => {reads++; return sample();}});
  for (const kind of ['json','mcp']) {
    await added(m, demo(kind));
    await assert.rejects(m.preview(demo(kind),secret), code('token_forbidden'));
    await assert.rejects(readSnapshot(demo(kind),secret), code('token_forbidden'));
  }
  await assert.rejects(m.preview(connection()), code('offline'));
  for (const bad of [base+'mcp/',base+'status.json',base+'mcp?x',base+'./mcp',
    base.replace('127.0.0.1','localhost')+'mcp',base.replace('127.0.0.1','[::1]')+'mcp',
    base.replace('47661','47662')+'mcp',base.replace('127.0.0.1','10.0.0.1')+'mcp']) {
    await assert.rejects(readSnapshot(connection('mcp',bad)), code('invalid_connection'));
  }
  assert.equal(reads,4);
});

test('atomic failures roll back add, selection and removal, and leave no temp file', async t => {
  const {m,dir} = fixture(t);
  const c = connection();
  await m.preview(c);
  const mockRename = () => t.mock.method(fs,'renameSync', () => { throw Error('filesystem failure'); });
  let lock = mockRename();
  await assert.rejects(m.add(c), code('storage_error'));
  assert.deepEqual(m.view(), {sources:[]});
  assert.deepEqual(fs.readdirSync(dir), []);
  lock.mock.restore();
  const id = await added(m);
  lock = mockRename();
  assert.throws(() => m.select(id,[]), code('storage_error'));
  assert.throws(() => m.remove(id), code('storage_error'));
  assert.deepEqual(m.view().sources[0].selected,['queue']);
  assert.deepEqual(fs.readdirSync(dir), ['monitor-sources.json']);
});

test('corrupt or oversized profile cannot be overwritten', async t => {
  const {manager,file} = fixture(t);
  for (const data of ['oops',Buffer.alloc(4*1024*1024+1)]) {
    fs.writeFileSync(file,data);
    const bad = manager();
    assert.throws(() => bad.view(), code('storage_error'));
    await assert.rejects(bad.add(connection()), code('storage_error'));
    assert.deepEqual(fs.readFileSync(file), Buffer.from(data));
  }
});

test('expired is valid and a snapshot over 30 seconds in the future is rejected', async t => {
  let doc = sample([], Date.now()-60000);
  const {m} = fixture(t, {transport:async () => doc});
  const id = await added(m);
  assert.equal(m.view().sources[0].stale,true);
  doc = sample([], Date.now()+60000);
  await assert.rejects(m.refresh(id), code('invalid_snapshot'));
  assert.equal(m.view().sources[0].stale,true);
});

test('shared concurrency cap, per-source coalescing, removal and close suppress late writes', async t => {
  let slow = false;
  const pending = [];
  const {m,dir} = fixture(t, {transport:async (_c,_token,signal) => {
    if (!slow) return sample();
    return new Promise(resolve => pending.push({resolve,signal}));
  }});
  const id = await added(m);
  slow = true;
  const refresh = m.refresh(id), preview = m.preview(connection('mcp'));
  assert.equal(m.refresh(id), refresh);
  assert.equal(m.view().sources[0].checking,true);
  await assert.rejects(m.preview(connection()), code('busy'));
  assert.equal(pending.length,2);
  m.remove(id);
  m.close();
  assert.ok(pending.every(p => p.signal.aborted));
  pending.forEach(p => p.resolve(sample()));
  await assert.rejects(refresh,code('cancelled'));
  await assert.rejects(preview,code('cancelled'));
  assert.deepEqual(m.view(),{sources:[]});
  assert.deepEqual(fs.readdirSync(dir),['monitor-sources.json']);
  await assert.rejects(m.preview(connection()),code('closed'));
});

test('source limit and duplicate check survive restarts', async t => {
  const {m,manager} = fixture(t);
  for (let i=0;i<12;i++) await added(m, connection('json','https://publisher.example/'+i));
  await assert.rejects(m.add(connection('json','https://publisher.example/2')),code('duplicate'));
  await assert.rejects(manager().add(connection()),code('limit'));
});

test('scheduler bounds concurrency, uses TTL and backs off on repeated failures', async t => {
  t.mock.timers.enable({apis:['Date','setInterval'],now:Date.now()});
  let hold = false, broken = false, calls = 0;
  const pending = [];
  const {m,manager} = fixture(t, {transport:async () => {
    calls++; if (hold) await new Promise(resolve => pending.push(resolve));
    if (broken) throw Error('network');
    return sample();
  }});
  for (let i=0;i<3;i++) await added(m,connection('json','https://publisher.example/'+i));
  m.close();
  const r = manager();
  hold = true; calls = 0;
  r.start(); r.start(); await turn();
  assert.equal(calls,2);
  t.mock.timers.tick(1000); await turn();
  assert.equal(calls,2);
  hold = false; broken = true;
  pending.forEach(done => done()); await turn();
  t.mock.timers.tick(1000); await turn();
  assert.equal(calls,3);
  t.mock.timers.tick(14000); await turn();
  assert.equal(calls,5);
  t.mock.timers.tick(1000); await turn();
  assert.equal(calls,6);
  t.mock.timers.tick(15000); await turn();
  assert.equal(calls,6);
  r.close();
  t.mock.timers.tick(300000); await turn();
  assert.equal(calls,6);
});

// A real local HTTP parser/server exercises the transport. Only this test process
// substitutes the final socket request. Production always uses its own HTTPS agent,
// DNS pin and certificate verification, with no input switch to enable this fixture.
async function wire(t, handler, answers = {4:['8.8.8.8'],6:['2606:4700:4700::1111']}) {
  const calls = [], queries = [], options = [], local = new http.Agent({keepAlive:false,proxyEnv:{}});
  const server = http.createServer(async (req,res) => {
    const chunks = [];
    for await (const b of req) chunks.push(b);
    const body = Buffer.concat(chunks).toString();
    calls.push({method:req.method, path:req.url, headers:req.headers, rpc:body ? JSON.parse(body) : null});
    handler(calls.at(-1),res,calls.length);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async () => {
    local.destroy(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  for (const n of [4,6]) t.mock.method(Resolver.prototype, 'resolve'+n, async host => {
    queries.push(host);
    return answers[n];
  });
  t.mock.method(https, 'request',(url, opts, cb) => {
    options.push({url,opts});
    return http.request({agent:local, hostname:'127.0.0.1',port:server.address().port,path:url.pathname,
      method:opts.method,headers:opts.headers,signal:opts.signal,maxHeaderSize:opts.maxHeaderSize},cb);
  });
  return {calls,queries,options};
}
function json(res, obj, headers = {}) {
  res.writeHead(200,{'Content-Type':'application/json',...headers}); res.end(JSON.stringify(obj));
}
const lookup = (fn,host,options) => new Promise((resolve,reject) =>
  fn(host, options, (err,address,family) => err ? reject(err) : resolve(family ? {address,family} : address)));

test('JSON GET uses pinned public addresses, original TLS authority, explicit bearer and no ambient credentials', async t => {
  const s = sample();
  const {calls,queries,options} = await wire(t, (_req,res) => json(res,s));
  assert.deepEqual(await readSnapshot(connection(),secret), s);
  assert.deepEqual(queries,['publisher.example.','publisher.example.']);
  const {url,opts} = options[0];
  assert.equal(url.hostname,'publisher.example');
  assert.deepEqual(opts.agent.options.proxyEnv,{});
  assert.notEqual(opts.agent,https.globalAgent);
  assert.equal(opts.rejectUnauthorized,true);
  assert.equal(opts.minVersion,'TLSv1.2');
  assert.deepEqual(await lookup(opts.lookup,url.hostname,{all:true}),[
    {address:'8.8.8.8',family:4},{address:'2606:4700:4700::1111',family:6}]);
  assert.deepEqual(await lookup(opts.lookup,url.hostname,{family:6}),{address:'2606:4700:4700::1111',family:6});
  await assert.rejects(lookup(opts.lookup,'other.example',{all:true}),code('blocked_address'));
  assert.equal(calls.length,1);
  assert.equal(calls[0].method,'GET');
  assert.equal(calls[0].headers.authorization,'Bearer '+secret);
  for (const h of ['cookie','proxy-authorization','mcp-session-id']) assert.equal(calls[0].headers[h],undefined);
});

test('mixed public/private answers and special literals fail before a request can be sent', async t => {
  const answers = {4:['8.8.8.8'],6:[]};
  const {options} = await wire(t, () => assert.fail('no network'), answers);
  for (const ip of ['::1','::ffff:127.0.0.1','2001:db8::1','fc00::1','fe80::1','2002:7f00::1','64:ff9b::1','3fff::1']) {
    answers[6] = [ip];
    await assert.rejects(readSnapshot(connection()),code('blocked_address'));
  }
  answers[6] = [];
  for (const ip of ['10.0.0.1','127.0.0.1','169.254.169.254','168.63.129.16','100.64.0.1','198.18.0.1','192.0.2.2','224.0.0.1']) {
    answers[4] = ['8.8.8.8',ip];
    await assert.rejects(readSnapshot(connection()),code('blocked_address'));
  }
  await assert.rejects(readSnapshot(connection('json','https://168.63.129.16/')),code('blocked_address'));
  assert.equal(options.length,0);
});

test('redirects, HTTP auth/errors, non-JSON, malformed bytes and size limits give stable errors', async t => {
  let reply;
  const {calls} = await wire(t, (_req,res) => reply(res));
  for (const [status,headers,body,error] of [
    [302,{Location:base+'mcp'},'','redirect'], [401,{},secret,'auth'], [503,{},secret,'http_error'],
    [200,{'Content-Type':'text/html'},'<p>','invalid_response'],
    [200,{'Content-Type':'application/json','Content-Encoding':'gzip'},'zip','invalid_response'],
    [200,{'Content-Type':'application/json'},Buffer.from([0xff]),'invalid_snapshot'],
    [200,{'Content-Type':'application/json','Content-Length':'9999999'},'x','too_large'],
    [200,{'Content-Type':'application/json'},Buffer.alloc(256*1024+1),'too_large'],
    [200,{'Content-Type':'application/json'},'{}','invalid_snapshot'],
  ]) {
    reply = res => {res.writeHead(status,headers);res.end(body);};
    await assert.rejects(readSnapshot(connection(),secret),code(error));
  }
  assert.equal(calls.length,9);
});

const session = 'session-42', version = '2025-11-25';
const init = () => ({jsonrpc:'2.0',id:1,result:{protocolVersion:version,capabilities:{resources:{},tools:{}},
  serverInfo:{name:'fixture',version:'1'}}});
const result = (snap = sample()) => ({jsonrpc:'2.0',id:2,result:{contents:[{uri:RESOURCE,mimeType:'application/json',text:JSON.stringify(snap)}]}});
function stateful(call,res,read = () => json(res,result())) {
  if (call.method === 'DELETE') {res.writeHead(204);res.end();return;}
  switch (call.rpc?.method) {
    case 'initialize': return json(res,init(),{'mcp-session-id':session,'Set-Cookie':'sid=ignored'});
    case 'notifications/initialized': res.writeHead(202);res.end();return;
    case 'resources/read': return read();
    default: res.writeHead(400);res.end();
  }
}
test('MCP reads exactly one resource, sends negotiated headers and disposes the session', async t => {
  const s = sample();
  const {calls,queries,options} = await wire(t,(call,res) => stateful(call,res,() => json(res,result(s))));
  assert.deepEqual(await readSnapshot(connection('mcp'),secret),s);
  assert.deepEqual(calls.map(c => c.rpc?.method ?? c.method), ['initialize','notifications/initialized','resources/read','DELETE']);
  assert.deepEqual(calls[0].rpc.params.capabilities,{});
  assert.equal(calls[0].rpc.params.protocolVersion,version);
  assert.equal(calls[0].headers['mcp-session-id'],undefined);
  assert.deepEqual(calls[2].rpc.params,{uri:RESOURCE});
  for (const c of calls) {
    assert.equal(c.headers.authorization,'Bearer '+secret);
    assert.equal(c.headers.cookie,undefined);
    assert.equal(c.path,'/status');
    assert.equal(c.headers.accept,'application/json, text/event-stream');
  }
  for (const c of calls.slice(1)) {
    assert.equal(c.headers['mcp-session-id'],session);
    assert.equal(c.headers['mcp-protocol-version'],version);
  }
  assert.equal(new Set(options.map(c => c.opts.lookup)).size,1);
  assert.equal(queries.length,2);
});

test('rejects unsupported negotiation, SSE, unsolicited RPC, wrong URI and ambiguous content; still disposes', async t => {
  let mode;
  const {calls} = await wire(t,(call,res) => {
    if (mode === 'version' && call.rpc?.method === 'initialize') {
      const r = init();r.result.protocolVersion = 'older';return json(res,r,{'mcp-session-id':session});
    }
    return stateful(call,res,() => {
      if (mode === 'sse') {res.writeHead(200,{'Content-Type':'text/event-stream'});return res.end('data: {}');}
      const r = result();
      if (mode === 'rpc') r.method = 'sampling/createMessage';
      if (mode === 'error') r.error = {message:secret};
      if (mode === 'id') r.id = 22;
      if (mode === 'uri') r.result.contents[0].uri = 'file:///unused';
      if (mode === 'blob') r.result.contents[0].blob = 'not-a-snapshot';
      if (mode === 'many') r.result.contents.push(r.result.contents[0]);
      if (mode === 'echo') r.result.contents[0].text = JSON.stringify({...sample(),title:session});
      return json(res,r);
    });
  });
  for (mode of ['version','sse','rpc','error','id','uri','blob','many','echo']) {
    await assert.rejects(readSnapshot(connection('mcp'),secret),
      code(['sse','version'].includes(mode) ? 'unsupported_mcp' : mode === 'echo' ? 'invalid_snapshot' : 'invalid_response'));
    assert.equal(calls.at(-1).method,'DELETE');
  }
});

test('lost MCP session reinitializes once within the same budget and accepts disposal 405', async t => {
  let reads = 0;
  const {calls,queries} = await wire(t,(call,res) => {
    if (call.method === 'DELETE') {res.writeHead(405);res.end();return;}
    stateful(call,res,() => {
      if (reads++ === 0) {res.writeHead(404);res.end();return;}
      return json(res,result());
    });
  });
  await readSnapshot(connection('mcp'));
  assert.equal(queries.length,2);
  assert.equal(calls.filter(c => c.rpc?.method === 'initialize').length,2);
  assert.equal(calls.filter(c => c.method === 'DELETE').length,2);
});

test('read cancellation still disposes an established session; no retry after cancel', async t => {
  const cancel = new AbortController();
  const {calls} = await wire(t,(call,res) => stateful(call,res,() => cancel.abort()));
  await assert.rejects(readSnapshot(connection('mcp'),'',cancel.signal),code('cancelled'));
  assert.equal(calls.at(-1).method,'DELETE');
});

test('a stalled response is cut off by the total five-second budget', async t => {
  const {calls} = await wire(t,() => {});
  const started = performance.now();
  await assert.rejects(readSnapshot(connection()),code('timeout'));
  const elapsed = performance.now() - started;
  assert.ok(elapsed >= 4500 && elapsed < 6500,'deadline elapsed '+elapsed);
  assert.equal(calls.length,1);
});
