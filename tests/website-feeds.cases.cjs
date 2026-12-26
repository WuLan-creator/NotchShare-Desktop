'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const https = require('node:https');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout:delay} = require('node:timers/promises');
const {WebsiteFeeds} = require('../ui/app/website-feeds.cjs');
const {ModuleHost} = require('../ui/app/module-host.cjs');
const {siteOps} = require('../ui/app/site-ops.cjs');

const grant = 'G'.repeat(43), token = 'T'.repeat(43);
const tag = '"' + '1a'.repeat(32) + '"';
const template = {schema:'notchshare.template.v1',title:'监控',reasons:{wait:'等待'},fields:['latency_ms','component']};
const config = endpoint => ({schema:'notchshare.website.v1',name:'业务监测',endpoint,template,scopes:['status']});
const privateConfig = endpoint => ({...config(endpoint),grant,scopes:['status','manual']});
const snap = () => ({schema:'notchshare.snapshot.v1',manual_online:true,requests:[],site_ops:{
  schema_version:1,inventory_revision:1,inventory_total:1,sites:[{site_id:'source',name:'站点',enabled:true,
    status:'degraded',reason_code:'wait',observed_at:'2026-01-01T00:00:00Z',stale_after_seconds:3}],
  incidents:[{incident_id:'incident',site_id:'source',event:'open'}],repairs:[{attempt_id:'attempt'}],
}});
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+jkQAAAAASUVORK5CYII=';
const card = now => ({id:'request-1',revision:1,job_id:'job-1',state:'pending',expires:now/1000+60,
  failures:0,image_base64:png,image_mime:'image/png',auto_allowed:true,auto_refresh_allowed:true,
  server:'native-override',answer:'DO-NOT-EXPOSE'});
const payload = (name, server, extra) => ({module:'server-ops',name,data:{server,id:'request-1',revision:1,...extra}});

function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'notch-feeds-test-'));
  const vault = new Map();
  const safeStorage = {
    isEncryptionAvailable:() => true,
    getSelectedStorageBackend:() => 'gnome_libsecret',
    encryptString:plaintext => {
      const opaque = crypto.randomBytes(32);
      vault.set(opaque.toString('hex'), plaintext);
      return opaque;
    },
    decryptString:value => vault.get(value.toString('hex')),
  };
  let now = Date.parse('2026-01-01T00:00:00Z');
  const instances = [];
  const create = opts => {
    const instance = new WebsiteFeeds({directory, safeStorage, now:() => now, ...opts});
    instances.push(instance);
    return instance;
  };
  const write = data => {
    const file = path.join(directory, crypto.randomUUID() + '.json');
    fs.writeFileSync(file, JSON.stringify(data));
    return file;
  };
  t.after(() => {
    for (const instance of instances) instance.close();
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    fs.rmSync(directory, {recursive:true, force:true});
  });
  return {directory, safeStorage, create, write, now:() => now, advance:ms => {now += ms;}};
}

// A disposable self-signed loopback certificate is trusted only by this test's
// requests. Production uses the normal TLS trust store; certificate checks stay on.
async function fixture(t, env) {
  const ssl = process.platform === 'win32'
    ? process.env.PATH.split(path.delimiter).map(p => path.resolve(p,'../usr/bin/openssl.exe')).find(p => fs.existsSync(p))
    : undefined;
  execFileSync(ssl || 'openssl', ['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes',
    '-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout','key.pem','-out','cert.pem'],
    {cwd:env.directory,windowsHide:true,stdio:'pipe'});
  const cert = fs.readFileSync(path.join(env.directory,'cert.pem'));
  const key = fs.readFileSync(path.join(env.directory,'key.pem'));
  const mock = {requests:[], trust:true, result:snap(), tag:undefined};
  const server = https.createServer({cert,key}, async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    const action = req.url.split('/').at(-1);
    mock.requests.push({action, method:req.method, headers:req.headers, body, port:req.socket.remotePort});
    if (mock.reply) return mock.reply(req,res,body);
    if (mock.tag && action === 'snapshot') res.setHeader('ETag',mock.tag);
    const value = action === 'enroll' ? {token,scopes:body.scopes} : action === 'action' ? {ok:true} : mock.result;
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify(value));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  mock.base = 'https://127.0.0.1:' + server.address().port + '/notchshare/v1/';
  const request = https.request.bind(https);
  t.mock.method(https,'request',(url,opts,cb) => {
    assert(url.startsWith(mock.base));
    assert.equal(opts.rejectUnauthorized,true);
    return request(url, mock.trust ? {...opts,ca:cert} : opts,cb);
  });
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return mock;
}
async function poll(feeds) {
  const immediate = feeds.snapshot();
  assert(Array.isArray(immediate.servers) && Array.isArray(immediate.requests));
  const until = Date.now() + 2500;
  while ([...feeds.feeds.values()].some(feed => feed.poll)) {
    assert(Date.now() < until, 'background poll did not settle');
    await delay(5);
  }
  return feeds.snapshot();
}

test('website preview is bounded, secret-free and supports combined or separate display templates', async t => {
  const e = setup(t), feeds = e.create();
  const raw = privateConfig('https://example.test/notchshare/v1/');
  const {template:separate, ...base} = raw;
  for (const docs of [[raw],[base,separate],[separate,base]]) {
    const preview = await feeds.choose(docs.map(e.write));
    assert.match(preview.id,/^feed-/);
    assert.deepEqual(preview,{id:preview.id,name:raw.name,endpoint:raw.endpoint,manual:true});
  }
  assert.equal(await feeds.choose([]),null);
  assert.deepEqual(feeds.view(),[]);
  assert(!fs.existsSync(feeds.file));
  for (const bad of [
    {endpoint:'http://example.test/'}, {endpoint:'https://example.test/no-slash'},
    {endpoint:'https://user@example.test/'}, {endpoint:'https://example.test/?secret=1/'},
    {grant:'short'}, {grant:undefined}, {scopes:['manual']}, {scopes:['status','repair']},
    {template:{...template,fields:['answer']}}, {template:{...template,fields:['component','component']}},
    {template:{...template,reasons:JSON.parse('{"__proto__":"text"}')}},
    {template:{...template,title:'<script>'}}, {template:{...template,script:'command'}},
    {name:grant}, {template:undefined},
  ]) await assert.rejects(feeds.choose([e.write({...raw,...bad})]));
  await assert.rejects(feeds.choose([e.write(raw),e.write(template)]));
  await assert.rejects(feeds.choose([e.write('x'.repeat(65536))]));
  const preview = await feeds.choose([e.write(raw)]);
  e.advance(600000);
  await assert.rejects(feeds.connect(preview.id,true), /失效/);
});

test('safeStorage checks the backend only on Linux and refuses weak storage before consuming a grant', async t => {
  const e = setup(t), data = e.write(privateConfig('https://example.test/notchshare/v1/'));
  for (const backend of ['basic_text','unknown']) {
    const linux = e.create({platform:'linux',safeStorage:{...e.safeStorage,getSelectedStorageBackend:() => backend}});
    const p = await linux.choose([data]);
    await assert.rejects(linux.connect(p.id,true),/凭据库/);
    assert.deepEqual(linux.view(),[]);
  }
  const win = e.create({platform:'win32',safeStorage:{...e.safeStorage,getSelectedStorageBackend:() => assert.fail()}});
  win.requireStorage();
  const unavailable = e.create({platform:'win32',safeStorage:{isEncryptionAvailable:() => false}});
  assert.throws(() => unavailable.requireStorage(),/凭据库/);
});

test('scoped enrollment, native host manual routing and credential binding survive restart', async t => {
  const e = setup(t), server = await fixture(t,e);
  const feeds = e.create({platform:'win32',safeStorage:{...e.safeStorage,getSelectedStorageBackend:() => assert.fail()}});
  const {id} = await feeds.choose([e.write(privateConfig(server.base))]);
  const pending = feeds.connect(id,true);
  await assert.rejects(feeds.connect(id,true),/失效/);
  await pending;
  const enroll = server.requests[0];
  assert.deepEqual(enroll.body,{grant,scopes:['status','manual']});
  assert.equal(enroll.headers.authorization,undefined);
  assert(Number(enroll.headers['content-length']) > 0);
  const disk = fs.readFileSync(feeds.file,'utf8');
  assert(!disk.includes(token) && !disk.includes(grant));
  feeds.close();
  const restored = e.create();
  server.result.requests = [card(e.now())];
  const v = await poll(restored);
  assert.equal(restored.view()[0].manualOnline,true);
  assert.equal(server.requests.at(-1).headers.authorization,'Bearer ' + token);
  assert.equal(v.requests[0].server,id);
  assert(!v.requests[0].auto_allowed && !v.requests[0].auto_refresh_allowed);
  assert.deepEqual(v.servers[0].site_ops.repairs,[]);
  assert.deepEqual(v.servers[0].site_ops.incidents,[]);
  assert(!JSON.stringify([v,restored.view()]).includes('DO-NOT-EXPOSE'));
  const host = new ModuleHost({feeds:restored,now:e.now,core:{call:() => assert.fail()}});
  t.after(() => host.close());
  host.refreshFeeds();
  const virtual = host.state.views['server-ops'].servers[0];
  assert.deepEqual(virtual.detailFields,template.fields);
  assert.deepEqual(virtual.reasonLabels,template.reasons);
  for (const name of ['repair_request','auto_claim','auto_refresh','auto_release','revoke']) {
    await assert.rejects(restored.action('module_action',payload(name,id)));
  }
  await assert.rejects(restored.action('module_action',payload('submit',id,{revision:9,answer:'test'})));
  await host.action('module_action',payload('submit',id,{answer:'test'}));
  const sent = server.requests.at(-1);
  assert.deepEqual(sent.body,{action:'answer',id:'request-1',revision:1,answer:'test'});
  assert.equal(sent.headers.authorization,'Bearer ' + token);
  assert.equal(fs.readFileSync(feeds.file,'utf8'),disk);
  restored.close();
  const count = server.requests.length;
  for (const change of [{endpoint:server.base+'different/'},{manual:false},{id:'feed-'+crypto.randomUUID()}]) {
    const settings = JSON.parse(disk);
    Object.assign(settings.feeds[0],change);
    fs.writeFileSync(feeds.file,JSON.stringify(settings));
    const altered = e.create();
    await poll(altered);
    assert.match(altered.view()[0].error,/凭据/);
    assert.equal(altered.view()[0].manualOnline,false);
  }
  assert.equal(server.requests.length,count);
});

test('public status is anonymous, empty fields hide details, grant consent may narrow but never expand', async t => {
  const e = setup(t), server = await fixture(t,e);
  const feeds = e.create({safeStorage:undefined});
  const raw = config(server.base);
  raw.template = {...template, fields:[]};
  server.result.requests = [card(e.now())];
  const preview = await feeds.choose([e.write(raw)]);
  await assert.rejects(feeds.connect(preview.id,true),/未授权/);
  await feeds.connect(preview.id,false);
  const virtual = await poll(feeds);
  assert.deepEqual(virtual.servers[0].detailFields,[]);
  assert.deepEqual(virtual.requests,[]);
  assert.equal(feeds.view()[0].manualOnline,false);
  assert.equal(server.requests.length,1);
  assert.equal(server.requests[0].headers.authorization,undefined);
  await assert.rejects(feeds.action('module_action',payload('refresh',preview.id)));
  feeds.remove(preview.id);
  assert.deepEqual(feeds.snapshot().servers,[]);
  const narrow = e.create();
  const auth = privateConfig(server.base);
  auth.template = {schema:template.schema};
  const selected = await narrow.choose([e.write(auth)]);
  await narrow.connect(selected.id,false);
  assert.deepEqual(server.requests.at(-1).body.scopes,['status']);
  const ro = await poll(narrow);
  assert(!Object.hasOwn(ro.servers[0],'detailFields'));
  assert.deepEqual(ro.requests,[]);
  assert.equal(server.requests.at(-1).headers.authorization, 'Bearer ' + token);
  narrow.remove(selected.id);
  server.reply = (_req,res) => res.end(JSON.stringify({token,scopes:['status','manual']}));
  const next = await narrow.choose([e.write(auth)]);
  await assert.rejects(narrow.connect(next.id,false), /格式/);
  assert.deepEqual(narrow.view(),[]);
});

test('website observations survive a restart during an outage and resume with the next valid response', async t => {
  const e = setup(t), server = await fixture(t,e), first = e.create();
  const {id} = await first.choose([e.write(privateConfig(server.base))]);
  await first.connect(id,true);
  server.result.requests = [card(e.now())];
  server.result.site_ops.sites[0].reason_text = 'DO-NOT-STORE';
  assert.equal((await poll(first)).requests.length,1);
  const file = first.observationFile;
  const cache = fs.readFileSync(file,'utf8');
  for (const privateValue of [token,grant,png,'request-1','DO-NOT-STORE']) assert(!cache.includes(privateValue));
  first.close();

  server.reply = (_req,res) => {res.statusCode=503; res.end('{}');};
  const restarted = e.create();
  const offline = (await poll(restarted)).servers[0];
  assert.equal(offline.online,false);
  assert.equal(offline.site_ops.sites[0].observed_at,'2026-01-01T00:00:00Z');
  assert.equal(siteOps(offline.site_ops,offline.online,e.now()).sites[0].display_status,'unknown');
  assert.deepEqual(restarted.snapshot().requests,[]);
  assert.equal(restarted.view()[0].manualOnline,false);
  await assert.rejects(restarted.action('module_action',payload('refresh',id)));

  e.advance(10000);
  delete server.reply;
  server.result = snap();
  server.result.site_ops.inventory_revision = 2;
  const recovered = (await poll(restarted)).servers[0];
  assert.equal(recovered.online,true);
  assert.equal(recovered.site_ops.inventory_revision,2);
  assert.equal(siteOps(recovered.site_ops,true,e.now()).sites[0].stale,true);

  e.advance(2000);
  server.reply = (_req,res) => {res.statusCode=403; res.end('{}');};
  assert.deepEqual((await poll(restarted)).servers[0].site_ops,undefined);
  restarted.close();
  const denied = e.create();
  assert.equal((await poll(denied)).servers[0].site_ops,undefined);
  denied.remove(id);
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).feeds,{});
});

test('conditional snapshots preserve expiry and discard invalid, image and error tags', async t => {
  const e = setup(t), server = await fixture(t,e), feeds = e.create();
  const {id} = await feeds.choose([e.write(privateConfig(server.base))]);
  await feeds.connect(id,true);
  const check = async (wait = 2000) => { e.advance(wait); return poll(feeds); };
  const sent = () => server.requests.at(-1).headers['if-none-match'];
  const notModified = (_req,res) => res.writeHead(304,{ETag:tag}).end();
  server.reply = notModified;
  assert.equal((await check(0)).servers[0].online,false);
  assert(feeds.view()[0].error);
  server.reply = null; server.tag = tag;
  server.result.requests = [{...card(e.now()),image_base64:null,expires:e.now()/1000+11}];
  assert.equal((await check(10000)).requests[0].state,'pending');
  assert.equal(sent(),undefined);
  const count = server.requests.length;
  feeds.snapshot(); feeds.snapshot();
  assert.equal(server.requests.length,count);
  server.reply = notModified;
  const cached = await check();
  assert.equal(sent(),tag);
  assert.equal(cached.servers[0].online,true);
  assert.equal(cached.requests[0].state,'expired');
  const port = server.requests.at(-1).port;
  await check();
  assert.equal(server.requests.at(-1).port,port);
  assert.equal(siteOps(cached.servers[0].site_ops,true,e.now()).sites[0].stale,true);
  await assert.rejects(feeds.action('module_action',payload('submit',id,{answer:'test'})));
  server.reply = (_req,res) => res.writeHead(503).end('PRIVATE');
  const failed = await check();
  assert.equal(failed.servers[0].online,false);
  assert.equal(failed.servers[0].site_ops.inventory_total,1);
  assert.deepEqual(failed.requests,[]);
  assert(!feeds.view()[0].error.includes('PRIVATE'));
  server.reply = null;
  server.result.requests = [card(e.now())];
  assert.equal((await check(10000)).requests[0].image_base64,png);
  assert.equal(sent(),undefined);
  server.result.requests = [];
  for (const invalid of ['W/' + tag, tag.toUpperCase(), '"not-a-sha"']) {
    server.tag = invalid;
    assert.equal((await check()).servers[0].online,true);
    assert.equal(sent(),undefined);
  }
  server.tag = tag;
  server.result.site_ops.inventory_total++;
  assert.equal((await check()).servers[0].online,false);
  server.result = snap();
  await check(10000);
  assert.equal(sent(),undefined);
  server.reply = (_req,res) => res.writeHead(304,{ETag:'"' + 'f'.repeat(64) + '"'}).end();
  assert.equal((await check()).servers[0].online,false);
});

test('TLS rejects an untrusted certificate, redirects, excess response size and late snapshots after removal', async t => {
  const e = setup(t), server = await fixture(t,e), feeds = e.create();
  const {id} = await feeds.choose([e.write(config(server.base))]);
  await feeds.connect(id,false);
  server.trust = false;
  assert.equal((await poll(feeds)).servers[0].online,false);
  assert.equal(server.requests.length,0);
  server.trust = true;
  server.reply = (_req,res) => res.writeHead(302,{Location:server.base+'PRIVATE'}).end();
  e.advance(60000); await poll(feeds);
  assert.match(feeds.view()[0].error,/重定向/);
  assert(!feeds.view()[0].error.includes('PRIVATE'));
  assert.equal(server.requests.length,1);
  server.reply = (_req,res) => res.writeHead(200,{'Content-Length':4194305}).end('{}');
  e.advance(60000); await poll(feeds);
  assert.match(feeds.view()[0].error,/格式/);
  const ready = Promise.withResolvers();
  server.reply = (_req,res) => ready.resolve(res);
  e.advance(60000); feeds.snapshot();
  const response = await ready.promise;
  feeds.remove(id);
  response.end(JSON.stringify(snap()));
  assert.deepEqual(feeds.snapshot(),{servers:[],requests:[]});
  assert.deepEqual(e.create().view(),[]);
});

test('manual refresh sends no answer and only a subsequent snapshot supplies its outcome', async t => {
  const e = setup(t), server = await fixture(t,e), feeds = e.create();
  const {id} = await feeds.choose([e.write(privateConfig(server.base))]);
  await feeds.connect(id,true);
  server.result.requests = [card(e.now())];
  await poll(feeds);
  await feeds.action('module_action',payload('refresh',id,{answer:'NEVER-SEND'}));
  assert.deepEqual(server.requests.at(-1).body,{action:'refresh',id:'request-1',revision:1});
  server.result.manual_online = false;
  server.result.requests = [{...card(e.now()),state:'expired',refresh_outcome:'no_new_code'}];
  const updated = await poll(feeds);
  assert.equal(updated.requests[0].refresh_outcome,'no_new_code');
  assert.equal(updated.requests[0].image_base64,undefined);
  assert.equal(feeds.view()[0].manualOnline,false);
  await assert.rejects(feeds.action('module_action',payload('refresh',id)));
});

test('manual action HTTP failures carry host error codes without returning the provider body or retrying', async t => {
  const e = setup(t), server = await fixture(t,e), feeds = e.create();
  const {id} = await feeds.choose([e.write(privateConfig(server.base))]);
  await feeds.connect(id,true);
  server.result.requests = [card(e.now())];
  for (const [status,code] of [[410,'server_ops_expired'],[409,'server_ops_handled'],[503,'server_ops_unavailable']]) {
    server.reply = null;
    await poll(feeds);
    server.reply = (_req,res) => res.writeHead(status).end('PRIVATE-RESPONSE');
    await assert.rejects(feeds.action('module_action',payload('submit',id,{answer:'test'})),
      error => error.code === code && error.message.includes(String(status)) && !error.message.includes('PRIVATE'));
  }
  assert.equal(server.requests.filter(req => req.action === 'action').length,3);
});
