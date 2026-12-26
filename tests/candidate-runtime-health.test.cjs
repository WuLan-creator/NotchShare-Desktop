'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {RuntimeHealth,snapshot}=require('../ui/app/runtime-health.cjs');
test('multi-device health reports a relayed sharing target without leaking device identity',()=>{
 const peers=[{id:'first-private',online:true,path:'direct'},{id:'second-private',online:true,path:'relay'},
   {id:'offline-private',online:false,path:'direct'}];
 const state=peer=>snapshot({peers,workspace:{autoUpdate:true},sharing:{peer}});
 const sample=state('second-private');
 assert.equal(sample.direct_peers,1);
 assert.equal(sample.relay_peers,1);
 assert.equal(sample.sharing_path,'relay');
 assert.equal(state('unknown').sharing_path,'none');
 assert.equal(state('offline-private').sharing_path,'offline');
 assert.doesNotMatch(JSON.stringify(sample),/private/);
});
test('keyboard counts require live, direct, authorized partners and expose only Mac permission flags',()=>{
 const peers=['private-a','private-b','private-c'].map((id,i)=>({id,online:true,path:i===1?'relay':'direct'}));
 const sharing={participants:peers.slice(0,2).map(p=>p.id),available:peers.map(p=>p.id),
   permissions:{input:true,accessibility:true,screen:false,extra:'private-info'}};
 const state={peers,sharing,workspace:{},kvm:{enabled:true}};
 const stats=snapshot(state);
 assert.equal(stats.kvm_participants,2);assert.equal(stats.kvm_ready_peers,1);
 assert.deepEqual(stats.mac_permissions,{accessibility:true,input:true,screen:false});
 assert.doesNotMatch(JSON.stringify(stats),/private/);
 assert.equal(snapshot({...state,kvm:{enabled:false}}).kvm_ready_peers,0);
 assert.equal(snapshot({...state,sharing:{}}).mac_permissions,undefined);
});
test('recovery history is bounded and never copies peer data or input contents',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ns-health-'));try{
  const health=new RuntimeHealth(dir,23),state={peers:[{id:'private-peer',name:'private-name',path:'direct',online:true}],sharing:{keyboard:true,clipboard:true,reason:'kvm_lan_required'},kvm:{enabled:false,error:'kvm_secret_payload',key:'private-key',events:[{key:'typed-private-data'}]},secret:'private-secret'};
  health.update(state);health.update(state);assert.equal(health.entries.length,1);assert.equal(health.entries[0].kvm_error,'');
  for(let i=0;i<140;i++)health.update({...state,kvm:{enabled:i%2===0}});
  const text=fs.readFileSync(health.file,'utf8');assert.equal(JSON.parse(text).entries.length,128);for(const privateText of ['private-peer','private-name','private-key','typed-private-data','private-secret','kvm_secret_payload'])assert(!text.includes(privateText));
 }finally{fs.rmSync(dir,{recursive:true});}
});
test('diagnostic storage failure does not throw into the input path',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ns-health-'));try{const blocker=path.join(dir,'file');fs.writeFileSync(blocker,'file');const health=new RuntimeHealth(blocker,23);health.update({});assert.equal(health.diagnostic().error,'health_log_failed');}finally{fs.rmSync(dir,{recursive:true});}
});
test('website health counts fresh observations and live manual requests without exposing feed data', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-health-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = Date.now();
  const site = (status, reason_code, fields) => ({
    name: 'CANARY-site', reason_text: 'CANARY-reason', enabled: true, status, display_status: status,
    observed_at: new Date(now).toISOString(), stale_after_seconds: 60, reason_code, ...fields,
  });
  const feed = {
    id: 'feed-CANARY', name: 'CANARY-feed', online: true, allowed: true, manualOnline: true,
    telemetry: { status: 'ok', sample: { cpu_percent: 99 } },
    site_ops: { status: 'ok', sites: [
      site('failed'), site('degraded'), site('waiting_verification', 'source_login_required'),
      site('backoff', 'source_rate_limit'), site('failed', 'queue_deferred'), site('healthy'),
      site('failed', '', { stale: true }), site('paused'), site('backoff'), site('unknown'),
    ] },
  };
  const server = { id: 'CANARY-real', online: true, allowed: true,
    telemetry: { status: 'partial', sample: { cpu_percent: 12 } } };
  const offline = { ...feed, id: 'feed-CANARY-offline', online: false,
    site_ops: { status: 'offline', sites: [site('failed')] } };
  const request = fields => ({ id: 'CANARY-req', server: feed.id, state: 'shown', failures: 0,
    expires: now / 1000 + 60, image_base64: 'CANARY-image', ...fields });
  const view = {
    servers: [server, feed, offline, { ...feed, id: 'feed-CANARY-blocked', allowed: false }],
    requests: [request(), request({ server: server.id, state: 'recognizing' }),
      request({ state: 'accepted' }), request({ failures: 3 }), request({ expires: now / 1000 }),
      request({ window_expires: now / 1000 }),
      request({ server: offline.id }), request({ server: 'feed-CANARY-blocked' })],
  };
  const state = { modules: { views: { 'server-ops': view } },
    websiteFeeds: [{ id: feed.id, endpoint: 'https://CANARY.invalid/', manual: true }] };
  const health = new RuntimeHealth(dir, 1);
  health.update(state);
  const stats = health.diagnostic().entries[0];
  assert.equal(stats.website_sites, 11);
  assert.equal(stats.website_issues, 4);
  assert.equal(stats.website_connections, 2);
  assert.equal(stats.website_online, 1);
  assert.equal(stats.website_manual_online, 1);
  assert.equal(stats.website_live_requests, 2);
  assert.equal(stats.server_authorized, 1);
  assert.equal(stats.server_online, 1);
  assert.equal(stats.server_telemetry, 1);
  assert.deepEqual(stats.server_metrics.map(s => s.cpu_percent), [12]);
  assert.ok(!fs.readFileSync(health.file, 'utf8').includes('CANARY'));
  assert.equal(snapshot(state, now + 60000).website_issues, 0);
  assert.equal(snapshot(state, now + 60000).website_live_requests, 0);
  feed.manualOnline = false;
  assert.equal(snapshot(state, now).website_manual_online, 0);
  assert.equal(snapshot(state, now).website_live_requests, 1);
});
