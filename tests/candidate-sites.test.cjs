'use strict';
require('./public-sites.cases.cjs');
require('./website-feeds.cases.cjs');
require('./site-verification.cases.cjs');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {siteOps,SiteAlerts}=require('../ui/app/site-ops.cjs'),{SiteRepairBridge}=require('../ui/app/site-repair.cjs'),codex=require('../ui/app/codex-repair.cjs');
const now=Date.parse('2026-11-10T01:00:00Z');
const site=()=>({site_id:'site-a',name:'测试站',kind:'source',enabled:true,status:'failed',sequence:1,component:'fetch',reason_code:'fetch_failed',reason_text:'测试故障',observed_at:new Date(now).toISOString().replace('.000',''),stale_after_seconds:60,consecutive_failures:2});
const event=()=>({incident_id:'incident-a',site_id:'site-a',revision:1,severity:'error',event:'open',component:'fetch',reason_code:'fetch_failed',reason_text:'测试故障',opened_at:'2026-11-10T01:00:00Z',updated_at:'2026-11-10T01:00:00Z'});
const raw=()=>({schema_version:1,inventory_revision:1,inventory_total:1,sites:[site()],incidents:[event()],repairs:[]});
const modules=(r=raw())=>({views:{'server-ops':{servers:[{id:'server-a',allowed:true,online:true,site_ops:siteOps(r,true,now)}]}}});
function tmp(t){const p=fs.mkdtempSync(path.join(os.tmpdir(),'notch-sites-test-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));return p;}
test('health distinguishes offline/stale/future sampling, disabled sources and real scheduling',()=>{
 assert.equal(siteOps(null,true,now).status,'unsupported');assert.equal(siteOps(raw(),false,now).sites[0].display_status,'unknown');
 assert.equal(siteOps(raw(),true,now+61000).sites[0].display_status,'unknown');assert.equal(siteOps(raw(),true,now-301000).sites[0].display_status,'unknown');
 for(const status of ['scheduled','backoff','waiting_verification','healthy']){const r=raw();r.sites[0].status=status;assert.equal(siteOps(r,true,now).sites[0].display_status,status);}
 const r=raw();r.sites[0].enabled=false;assert.equal(siteOps(r,true,now+999999).sites[0].display_status,'paused');
});
test('inventory completeness and public lease/command redaction',()=>{
 const r=raw();r.inventory_total=2;assert.equal(siteOps(r,true,now).status,'invalid');r.inventory_total=1;r.sites[0].password='CANARY';r.incidents[0].command='CANARY';r.repairs=[{attempt_id:'attempt-a',incident_id:'incident-a',lease_id:'CANARY',state:'running',revision:1}];assert(!JSON.stringify(siteOps(r,true,now)).includes('CANARY'));
});
test('alerts persist dedupe, severity escalation and respect CAPTCHA priority',t=>{
 const file=path.join(tmp(t),'alerts.json'),alerts=[];let a=new SiteAlerts({file,alert:v=>alerts.push(v),now:()=>now});const m=modules();m.urgent=1;a.update(m);assert.equal(alerts.length,0);m.urgent=0;a.update(m);a.update(m);assert.equal(alerts.length,1);
 a=new SiteAlerts({file,alert:v=>alerts.push(v),now:()=>now});a.update(m);assert.equal(alerts.length,1);m.views['server-ops'].servers[0].site_ops.incidents[0].severity='critical';a.update(m);assert.equal(alerts.length,2);
});
test('failed alert persistence is visible and never commits dedupe state',()=>{
 const a=new SiteAlerts({file:'not-existing-site-alert-test',now:()=>now,save:()=>{throw Error();},alert:()=>assert.fail()});a.update(modules());assert.equal(a.error,'repair_storage');assert.deepEqual(a.seen,{});
});
test('one write and one highest-severity alert consume the entire cross-source batch', t => {
  const file = path.join(tmp(t), 'alerts.json'), alerts = [];
  let writes = 0;
  const options = { file, now: () => now, alert: payload => alerts.push(payload),
    save: (dest, value) => { writes++; fs.writeFileSync(dest, JSON.stringify(value)); } };
  const m = modules(), view = m.views['server-ops'];
  view.servers.push({ ...view.servers[0], id: 'feed-b', site_ops: siteOps(raw(), true, now) });
  view.servers[1].site_ops.incidents[0].severity = 'critical';
  const a = new SiteAlerts(options);
  a.update(m);
  a.update(m);
  new SiteAlerts(options).update(m);
  assert.deepEqual(alerts, [{ server: 'feed-b', site: 'site-a', incident: 'incident-a' }]);
  assert.equal(writes, 1);
  assert.deepEqual(Object.keys(a.seen).sort(), ['feed-b:incident-a', 'server-a:incident-a']);
});
test('incidents need a fresh confirmed site issue on an available source', t => {
  const a = new SiteAlerts({ file: path.join(tmp(t), 'alerts.json'), now: () => now,
    save: () => assert.fail('unexpected write'), alert: () => assert.fail('unexpected alert') });
  for (const edit of [
    s => { s.online = false; }, s => { s.allowed = false; },
    s => { s.site_ops.status = 'invalid'; }, s => { s.site_ops.sites = []; },
    s => { s.site_ops.incidents.unshift({ ...event(), revision: 2, event: 'resolved' }); },
    s => { s.site_ops.incidents[0].reason_code = 'queue_deferred'; },
    ...[{ stale: true }, { enabled: false }, { observed_at: null },
      { observed_at: new Date(now - 60000).toISOString() }, { reason_code: 'queue_deferred' },
      ...['healthy', 'paused', 'scheduled', 'unknown', 'backoff'].map(display_status => ({ display_status }))
    ].map(fields => s => Object.assign(s.site_ops.sites[0], fields))
  ]) {
    const m = modules();
    edit(m.views['server-ops'].servers[0]);
    a.update(m);
    assert.equal(a.error, '');
  }
});
test('incident-free feed issues batch once and rearm per site only on fresh recovery', t => {
  const file = path.join(tmp(t), 'alerts.json'), alerts = [];
  const options = { file, now: () => now, alert: payload => alerts.push(payload) };
  const sites = [
    ['failed', 'fetch_failed'], ['degraded', 'partial'], ['waiting_verification', 'verification_needed'],
    ['backoff', 'source_rate_limit'], ['backoff', 'queue_deferred'],
  ].map(([status, reason_code], i) => ({ ...site(), status, reason_code, site_id: 'site-' + i }));
  const m = modules({ ...raw(), sites, inventory_total: sites.length, incidents: [] });
  const server = m.views['server-ops'].servers[0];
  let a = new SiteAlerts(options);
  a.update(m);
  assert.deepEqual(alerts, [{ server:'server-a', site:'site-2' }]);
  server.id = 'feed-a';
  a.update(m);
  a = new SiteAlerts(options);
  a.update(m);
  assert.equal(alerts.length, 2);
  assert.deepEqual(Object.keys(a.seen).sort(), [...[0,1,2,3].map(i => 'feed-a:site:site-' + i), 'server-a:site:site-2']);
  const row = server.site_ops.sites[3];
  const limited = { ...row };
  Object.assign(row, { status: 'healthy', display_status: 'healthy', stale: true });
  a.update(m);
  Object.assign(row, limited);
  a.update(m);
  assert.equal(alerts.length, 2);
  Object.assign(row, { status: 'healthy', display_status: 'healthy' });
  a.update(m);
  Object.assign(row, limited);
  a = new SiteAlerts(options);
  a.update(m);
  a.update(m);
  assert.deepEqual(alerts.slice(2), [{ server: 'feed-a', site: 'site-3' }]);
});
test('incident-free login dedupes across restart and rearms only after a fresh healthy observation', t => {
  const file = path.join(tmp(t), 'alerts.json'), alerts = [];
  const options = { file, now: () => now, alert: e => alerts.push(e) };
  const login = raw();
  login.incidents = [];
  Object.assign(login.sites[0], { status: 'waiting_verification', reason_code: 'source_login_required' });
  new SiteAlerts(options).update(modules(login));
  const a = new SiteAlerts(options);
  login.sites[0].sequence++;
  login.sites[0].reason_code = 'login_required';
  const healthy = raw();
  healthy.sites[0].status = 'healthy';
  const stale = modules(healthy);
  stale.views['server-ops'].servers[0].site_ops.sites[0].stale = true;
  a.update(stale);
  a.update(modules(login));
  assert.equal(alerts.length, 1);
  a.update({ ...modules(healthy), urgent: 1 });
  login.sites[0].status = 'login_required';
  a.update({ ...modules(login), urgent: 1 });
  assert.equal(alerts.length, 1);
  new SiteAlerts(options).update(modules(login));
  assert.equal(alerts.length, 2);
});
function bridge(t,{platform='win32',run=async()=>{throw Error('codex_unavailable');},claim={},action}={}){
 const calls=[],file=path.join(tmp(t),'repair.json');let executions=0;
 const core={call:async(a,p)=>{calls.push(p);if(action)return action(p);return {accepted:true,incident_id:'incident-a',attempt_id:'attempt-a',executor_id:'windows-id',lease_id:'PRIVATE',lease_remaining_ms:88000,state:p.name==='repair_claim'?'claimed':p.data.state||'queued',reason_code:p.data.reason_code,...claim};}};
 const b=new SiteRepairBridge({core,file,platform,now:()=>now,run:async v=>{executions++;return run(v);}});t.after(()=>b.close());return {b,calls,file,count:()=>executions};
}
function queued(){const r=raw();r.repairs=[{attempt_id:'attempt-a',incident_id:'incident-a',executor_id:'windows-id',state:'queued',revision:1,updated_at:'2026-11-10T01:00:00Z'}];return modules(r);}
test('UOS never claims or launches; wrong executor and stale/offline incidents never launch',async t=>{
 const h=bridge(t,{platform:'linux'});h.b.update(queued(),'windows-id');assert.equal(h.calls.length,0);
 const w=bridge(t);await w.b.step(queued(),'other-device');assert.equal(w.count(),0);const m=queued();m.views['server-ops'].servers[0].site_ops.sites[0].stale=true;await w.b.step(m,'windows-id');assert.equal(w.calls.length,0);
});
test('automatic request is once per incident across restart',async t=>{
 const h=bridge(t);await h.b.step(modules(),'windows-id');await h.b.step(modules(),'windows-id');assert.equal(h.calls.length,1);
 const again=new SiteRepairBridge({core:h.b.core,file:h.file,now:()=>now});await again.step(modules(),'windows-id');assert.equal(h.calls.length,1);again.close();
});
test('unavailable Codex reports not_started to authority and does not retry',async t=>{
 const h=bridge(t);await h.b.step(queued(),'windows-id');await h.b.step(queued(),'windows-id');assert.equal(h.count(),1);const result=h.calls.find(p=>p.name==='repair_result');assert.equal(result.data.state,'not_started');assert.equal(result.data.reason_code,'codex_unavailable');assert(!fs.readFileSync(h.file,'utf8').includes('PRIVATE'));
});
test('claim ownership and expiry are checked before dispatch',async t=>{
 for(const claim of [{executor_id:'wrong'},{lease_remaining_ms:0},{incident_id:'wrong'}]){const h=bridge(t,{claim});await assert.rejects(h.b.step(queued(),'windows-id'),/repair_unavailable/);assert.equal(h.count(),0);}
});
test('a completed conversation without a conclusion reports its actual failure immediately',async t=>{
 const h=bridge(t,{run:async({onReceipt,onComplete})=>{
  onReceipt({message_id:'real-message',turn_id:'real-turn'});
  assert.equal(h.calls.at(-1).name,'repair_heartbeat');
  onComplete({state:'failed',reason:'codex_outcome_missing'});
 }});
 await h.b.step(queued(),'windows-id');
 const r=h.calls.find(p=>p.name==='repair_result').data;
 assert.equal(r.state,'failed');assert.equal(r.reason_code,'codex_outcome_missing');
 assert.equal(r.message_id,'real-message');assert.equal(r.turn_id,'real-turn');
 assert(!h.calls.some(p=>p.data.state==='validating'));
});
test('an alleged verified result cannot replace the website conclusion',async t=>{
 const h=bridge(t,{run:async({onReceipt,onComplete})=>{
  onReceipt({message_id:'real-message',turn_id:'real-turn'});
  onComplete({state:'verified',reason:'verified'});
 }});
 await h.b.step(queued(),'windows-id');
 assert.equal(h.calls.at(-1).data.reason_code,'codex_verification_missing');
 assert(!h.calls.some(p=>p.data.state==='succeeded'));
});
test('independent verification during execution wins a race with turn completion',async t=>{
 const ids={incident_id:'incident-a',attempt_id:'attempt-a',executor_id:'windows-id'};
 let verified=false;
 const h=bridge(t,{
  run:async({onReceipt,onComplete,clock,queueUntil})=>{
   assert(queueUntil-clock()>59000);
   h.b.now=()=>now+9*60*60*1000;
   onReceipt({message_id:'real-message',turn_id:'real-turn'});
   verified=true;
   onComplete({state:'verified',reason:'verified'});
  },
  action:({name})=>verified ? {...ids,accepted:false,state:'succeeded',reason_code:'attempt_closed'} : {
   ...ids,accepted:true,lease_id:'PRIVATE',lease_remaining_ms:88000,
   lease_expires:Math.floor(now/1000)-20,state:name==='repair_claim'?'claimed':'running',
  },
 });
 await h.b.step(queued(),'windows-id');
 assert.equal(h.calls.filter(p=>p.name==='repair_heartbeat').length,2);
 assert(!h.calls.some(p=>p.name==='repair_result'));
 assert.equal(Object.values(h.b.rows).at(-1).phase,'succeeded');
});
test('ambiguous dispatch cannot be retried or reported as definitely not started',async t=>{
 const h=bridge(t,{run:async()=>{const e=Error('codex_timeout');e.mayHaveStarted=true;throw e;}});await h.b.step(queued(),'windows-id');assert.equal(h.calls.find(p=>p.name==='repair_result').data.state,'blocked');await h.b.step(queued(),'windows-id');assert.equal(h.count(),1);
});
test('disk failure prevents external dispatch and reports a visible error',async t=>{
 const h=bridge(t);h.b.save=()=>{throw Error('repair_storage');};h.b.update(queued(),'windows-id');await h.b.pending;assert.equal(h.b.error,'repair_storage');assert.equal(h.count(),0);
});
test('official shared-server connector uses fixed chat, actual receipts and no policy overrides',async()=>{
 const calls=[],receipts=[],completion=[];const rpc={events:()=>{},init:async()=>{},close:()=>{},call:async(method,p)=>{calls.push([method,p]);if(method==='thread/read')return {thread:{id:codex.THREAD,status:{type:'idle'}}};if(method==='turn/start'){setTimeout(()=>{rpc.events({method:'item/started',params:{threadId:codex.THREAD,turnId:'turn-real',item:{type:'userMessage',id:'message-real'}}});rpc.events({method:'turn/completed',params:{threadId:codex.THREAD,turn:{id:'turn-real',status:'completed'}}});},10);return {turn:{id:'turn-real',items:[]}};}return {};}};
 await codex.run({event:event(),attempt:{attempt_id:'attempt-a'},signal:new AbortController().signal,onReceipt:r=>receipts.push(r),onComplete:r=>completion.push(r),find:()=>'/fixture',connect:()=>rpc});
 assert.equal(receipts[0].message_id,'message-real');assert.equal(completion[0].reason,'codex_outcome_missing');assert(calls.every(([m,p])=>p.threadId===codex.THREAD));const start=calls.find(([m])=>m==='turn/start')[1];assert.deepEqual(Object.keys(start).sort(),['input','threadId']);
});
test('busy chat retracts an unstarted job without steering the active turn',async()=>{
 const calls=[];let clock=0;
 await assert.rejects(codex.run({
  event:event(),attempt:{attempt_id:'attempt-a'},queueUntil:10,clock:()=>clock,
  signal:new AbortController().signal,find:()=>'/fixture',onReceipt:()=>assert.fail(),onComplete:()=>assert.fail(),
  connect:()=>({init:async()=>{},close:()=>{},call:async(m)=>{
   calls.push(m);
   if(m==='thread/read')return {thread:{id:codex.THREAD,status:{type:'active'}}};
   if(m==='thread/queue/add'){clock=11;return {queuedSubmission:{id:'pending'}};}
   if(m==='thread/queue/delete')return {};
   assert.fail(m);
  }}),
 }),error=>error.message==='codex_busy'&&error.mayHaveStarted===false);
 assert.deepEqual(calls,['thread/read','thread/queue/add','thread/queue/delete']);
});

test('shared control proxy uses a WebSocket handshake before sending RPC',async t=>{
 const {once,EventEmitter}=require('node:events');
 const {PassThrough}=require('node:stream');
 const net=require('node:net');
 const {WebSocketServer}=require('ws');
 const server=new WebSocketServer({host:'127.0.0.1',port:0});
 await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const seen=[];
 server.on('connection',ws=>ws.on('message',buf=>{
  const msg=JSON.parse(buf);
  seen.push(msg.method);
  if(msg.id)ws.send(JSON.stringify({id:msg.id,result:{method:msg.method}}));
 }));
 const rpc=new codex.Rpc('fixture-proxy',(file,args)=>{
  assert.equal(file,'fixture-proxy');
  assert.deepEqual(args,['app-server','proxy']);
  const transport=net.connect(server.address().port,'127.0.0.1');
  return Object.assign(new EventEmitter(),{
   stdin:transport,stdout:transport,stderr:new PassThrough(),kill:()=>transport.destroy(),
  });
 });
 try{
  await rpc.init();
  assert.deepEqual(await rpc.call('thread/read',{threadId:codex.THREAD,includeTurns:false}),{method:'thread/read'});
  assert.deepEqual(seen,['initialize','initialized','thread/read']);
 }finally{rpc.close();}
});
test('an existing writer receives the queued request and yields a matching completed turn',async()=>{
 const called=[],receipts=[],completions=[];
 let clientId,polls=0,clock=0;
 const rpc={init:async()=>{},close:()=>{},call:async(method,params)=>{
  called.push(method);
  assert.equal(params.threadId,codex.THREAD);
  if(method==='thread/read')return {thread:{id:codex.THREAD,status:{type:'notLoaded'}}};
  if(method==='thread/resume')throw Error('codex_busy');
  if(method==='thread/queue/add'){
   clientId=params.clientUserMessageId;
   assert(!/\d{4}-\d\d-\d\dT/.test(params.input[0].text));
   return {queuedSubmission:{id:'queued-test'}};
  }
  if(method==='thread/turns/list'){
   polls++;
   clock+=47000;
   return {data:[{id:'unrelated',completedAt:5,status:'completed',items:[{type:'userMessage',id:'other',clientId:'other'}]},
    {id:'turn-test',completedAt:polls>1?10:null,status:polls>1?'completed':'interrupted',items:[{type:'userMessage',id:'message-test',clientId},{type:'agentMessage',phase:'final_answer',text:'需要审批。\nNOTCHSHARE_REPAIR_RESULT attempt-a approval_required'}]}]};
  }
  assert.fail('unexpected '+method);
 }};
 await codex.run({event:event(),attempt:{attempt_id:'attempt-a'},signal:new AbortController().signal,queueUntil:45000,clock:()=>clock,
  onReceipt:x=>receipts.push(x),onComplete:x=>completions.push(x),find:()=>'/fixture',connect:()=>rpc});
 assert.deepEqual(receipts,[{turn_id:'turn-test',message_id:'message-test'}]);
 assert.deepEqual(completions,[{turn_id:'turn-test',message_id:'message-test',state:'blocked',reason:'approval_required'}]);
 assert.equal(polls,2);
 assert(!called.includes('turn/start'));
});

test('a disabled relay reply expires as a transport decision, while the incident remains deduplicated',async t=>{
 let clock=now,enabled=false;
 const replies=new Map();
 const h=bridge(t,{action:({data})=>{
  if(!replies.has(data.request_id))replies.set(data.request_id,enabled
   ? {accepted:true,attempt_id:'attempt-a'}
   : {accepted:false,reason_code:'repair_disabled'});
  return replies.get(data.request_id);
 }});
 h.b.now=()=>clock;
 await h.b.step(modules(),'windows-id');
 enabled=true;
 clock+=5000;
 await h.b.step(modules(),'windows-id');
 assert.equal(Object.keys(h.b.rows).length,0);
 clock+=55000;
 await h.b.step(modules(),'windows-id');
 assert.equal(Object.keys(h.b.rows).length,1);
 clock+=60000;
 await h.b.step(modules(),'windows-id');
 assert.equal(h.calls.length,3);
 assert.equal(replies.size,2);
});
