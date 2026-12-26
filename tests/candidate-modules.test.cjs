'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),Module=require('node:module');
const {ModuleHost}=require('../ui/app/module-host.cjs');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+jkQAAAAASUVORK5CYII=';
const summary=()=>({id:'server-ops',title:'服务器协作',enabled:true,state:'running',error:'',permissions:['net.peer','notify','hotkey','settings'],priority:95});
const request=(extra={})=>({server:'server-a',id:'captcha-a',revision:1,job_id:'job-a',job_name:'仅测试的隔离任务',state:'pending',expires:700,failures:0,image_mime:'image/png',image_base64:png,...extra});
const view=(extra={})=>({id:'server-ops',enabled:true,state:'running',error:'',servers:[{id:'server-a',name:'隔离测试代理',online:true,allowed:true}],pairs:[],requests:[request()],...extra});
function harness(){
  let time=100000,held=0,externalHolds=0;
  const h={list:[summary()],raw:view(),calls:[],expansions:[],notices:[],changes:[],timers:new Map(),nextTimer:0};
  h.core={call:async(action,fields)=>{
    h.calls.push([action,structuredClone(fields)]);
    if(h.reply)return h.reply(action,fields);
    if(action==='module_list')return {modules:structuredClone(h.list)};
    if(action==='module_view')return structuredClone(h.raw);
    return {state:'submitted'};
  }};
  h.host=new ModuleHost({core:h.core,now:()=>time,changed:s=>h.changes.push(s),expand:(...args)=>h.expansions.push(args),hold:value=>{held+=value?1:-1;assert(held>=0);},canCollapse:()=>held+externalHolds===0,notify:(value,open)=>h.notices.push({value,open}),setTimer:fn=>{const id=++h.nextTimer;h.timers.set(id,fn);return id;},clearTimer:id=>h.timers.delete(id)});
  h.advance=ms=>{time+=ms;h.host.reconcile();};h.held=()=>held;h.externalHold=value=>{externalHolds=value;};
  h.pull=async()=>{h.host.update();await h.host.pending;};
  return h;
}

test('first real IPC request expands without activating; repeated snapshots do not steal focus or renotify',async()=>{
  const h=harness();try{
    await h.pull();await h.pull();assert.equal(h.host.state.urgent,1);assert.deepEqual(h.expansions,[[true,false]]);assert.equal(h.notices.length,1);assert.deepEqual(h.notices[0].value,{count:1});assert.equal(h.host.state.focusRequest,1);
    h.notices[0].open();assert.deepEqual(h.expansions.at(-1),[true,true]);assert.equal(h.host.state.focusRequest,2);
  }finally{h.host.close();assert.equal(h.held(),0);}
});

test('120 second challenge lease clears input holds even while typing; stale polling never extends it',async()=>{
 const h=harness();try{
  h.raw.requests=[request({window_id:"window-a",opened_at:100,window_expires:220,expires:220})];
  await h.pull();h.advance(119000);assert.equal(h.host.state.views['server-ops'].requests[0].window_expires,220);assert.equal(h.expansions.length,1);await h.pull();
  h.host.focus(true);assert.equal(h.held(),2);h.advance(1000);
  assert.equal(h.host.state.urgent,0);assert.equal(h.held(),0);assert.deepEqual(h.expansions.at(-1),[false,false]);
  await h.pull();assert.equal(h.host.state.views['server-ops'].requests[0].state,'expired');assert(!JSON.stringify(h.host.state).includes(png));
  const count=h.calls.length;
  await assert.rejects(h.host.action('module_action',{module:'server-ops',name:'submit',data:{server:'server-a',id:'captcha-a',revision:1,answer:'LATE'}}),/server_ops_handled/);
  assert.equal(h.calls.length,count);
  await h.host.action('module_action',{module:'server-ops',name:'refresh',data:{server:'server-a',id:'captcha-a',revision:1}});
  assert(h.calls.some(([a,f])=>a==='module_action'&&f.name==='refresh'));
 }finally{h.host.close();}
});

test('only editable online images open; reconnect reopens once and keeps the original expiry',async()=>{
 const h=harness(),restores=[];h.host.restore=close=>restores.push(close);
 try{
  h.raw.servers[0].online=false;await h.pull();assert.equal(h.notices.length,0);
  h.raw.servers[0].online=true;
  for(const bad of [{state:'recognizing'},{image_base64:'AAAA'},{failures:3}]){
   h.raw.requests=[request(bad)];await h.pull();assert.equal(h.notices.length,0);
  }
  h.raw.requests=[request()];await h.pull();await h.pull();assert.equal(h.notices.length,1);
  h.advance(10000);h.externalHold(1);h.raw.servers[0].online=false;await h.pull();
  assert.deepEqual(restores,[false]);const before=h.expansions.length;
  h.notices[0].open();assert.equal(h.expansions.length,before);
  h.raw.servers[0].online=true;await h.pull();await h.pull();assert.equal(h.notices.length,2);assert.equal(h.host.deadline,220000);
  h.raw.requests.unshift(request({id:'b',job_id:'b'}));await h.pull();assert.equal(h.notices.length,2);
  assert.equal(JSON.parse(h.host.target)[1],'captcha-a');h.raw.requests[1].state='handled_elsewhere';await h.pull();
  assert.equal(JSON.parse(h.host.target)[1],'b');h.externalHold(0);h.raw.requests=[];await h.pull();assert.deepEqual(restores,[false,true]);
 }finally{h.host.close();}
});

test('a new agent grants 120 seconds to get a code and only the current command result ends that wait',async()=>{
 const h=harness();
 const current=()=>h.host.state.views['server-ops'].requests[0];
 h.raw.requests=[request({state:'expired',expires:99,refresh_command_until:180,refresh_outcome:'confirmation_required'})];
 h.reply=async(action)=>action==='module_list'?{modules:h.list}:action==='module_view'?structuredClone(h.raw):
  {state:'refreshed',revision:1,refresh_wait_seconds:120,refresh_command_until:220};
 try{
  await h.pull();
  await h.host.action('module_action',{module:'server-ops',name:'refresh',data:{server:'server-a',id:'captcha-a',revision:1}});
  await h.host.pending;
  h.advance(119000);
  assert.equal(current().state,'refreshed');
  assert.equal(current().expires,220);
  assert.equal(current().refresh_outcome,undefined);
  h.raw.requests[0].refresh_command_until=220;
  await h.pull();
  assert.equal(current().state,'expired');
  assert.equal(current().refresh_outcome,'confirmation_required');
  assert.equal(current().refresh_timed_out,undefined);
 }finally{h.host.close();}
});

test('new image in the same window cannot extend its first received deadline',async()=>{
 const h=harness();try{
  h.raw.requests=[request({window_id:'same',opened_at:100,window_expires:160,expires:160})];await h.pull();
  h.advance(40000);
  h.raw.requests=[request({revision:2,window_id:'same',opened_at:102,window_expires:162,expires:162})];await h.pull();
  assert.equal(h.host.state.views['server-ops'].requests[0].expires,160);
  h.advance(20000);assert.equal(h.host.state.urgent,0);
 }finally{h.host.close();}
});

test('a manual refresh times out without reviving the old code or shortening a new window',async()=>{
 const h=harness();
 try{
  h.raw.requests=[request({state:'expired',window_id:'old-window',opened_at:30,window_expires:90,expires:90})];
  const current=()=>h.host.state.views['server-ops'].requests[0];
  await h.pull();
  await h.host.action('module_action',{module:'server-ops',name:'refresh',data:{server:'server-a',id:'captcha-a',revision:1}});
  await h.host.pending;
  assert.equal(current().state,'refreshed');
  assert.equal(current().expires,130);
  assert.equal(current().image_base64,undefined);
  h.advance(30000);
  await h.pull();
  assert.equal(current().state,'expired');
  assert.equal(current().refresh_timed_out,true);
  assert.equal(current().image_base64,undefined);
  h.raw.requests=[request({revision:2,window_id:'new-window',opened_at:130,window_expires:190,expires:190})];
  await h.pull();
  assert.equal(current().state,'pending');
  assert.equal(current().refresh_timed_out,undefined);
  assert.equal(current().expires,190);
  assert.equal(current().image_base64,png);
 }finally{h.host.close();}
});

test('expiry, disable and attention timeout never release another feature hold or collapse its panel',async()=>{
  const h=harness();try{
    await h.pull();h.externalHold(1);h.advance(121000);assert.deepEqual(h.expansions,[[true,false]]);assert.equal(h.held(),0);
    h.host.activate();h.advance(600000);assert.equal(h.host.state.urgent,0);assert.equal(h.host.state.views['server-ops'].requests[0].state,'expired');assert(!JSON.stringify(h.host.state).includes(png));assert.equal(h.expansions.some(([open])=>!open),false);
  }finally{h.host.close();}
});

test('submitted and verifying stay visible; success clears content and collapses after exactly three seconds',async()=>{
  const h=harness();try{
    await h.pull();h.raw.requests=[request({state:'submitted'})];await h.pull();assert.equal(h.expansions.length,1);assert(!JSON.stringify(h.host.state).includes(png));
    h.raw.requests=[request({state:'verifying'})];await h.pull();h.advance(10000);assert.equal(h.expansions.length,1);
    h.raw.requests=[request({state:'accepted'})];await h.pull();h.advance(2999);assert.equal(h.expansions.length,1);h.advance(1);assert.deepEqual(h.expansions.at(-1),[false,false]);assert.equal(h.host.state.urgent,0);
  }finally{h.host.close();}
});

test('later keeps the urgent badge and the same snapshot cannot reopen it; a new revision can',async()=>{
  const h=harness();try{
    await h.pull();await h.host.action('module_action',{module:'server-ops',name:'later',data:{server:'server-a',id:'captcha-a',revision:1}});await h.host.pending;
    const count=h.expansions.length;await h.pull();assert.equal(h.expansions.length,count);assert.equal(h.host.state.urgent,1);assert.deepEqual(h.expansions.at(-1),[false,false]);
    h.raw.requests=[request({revision:2})];await h.pull();assert.deepEqual(h.expansions.at(-1),[true,false]);
  }finally{h.host.close();}
});

test('module updates return immediately, coalesce stalled IPC, and leave desktop status available',async()=>{
  const h=harness();let resume;
  h.reply=async action=>action==='module_list'?new Promise(resolve=>{resume=resolve;}):{peers:[],transfers:[]};
  try{
    assert.equal(h.host.update(),undefined);const pending=h.host.pending;h.host.update();assert.equal(h.host.pending,pending);assert.equal(h.calls.length,1);
    assert.deepEqual(await h.core.call('status'),{peers:[],transfers:[]});resume({modules:[]});await pending;assert.equal(h.host.state.error,'');
  }finally{h.host.close();}
});

test('a module failure is visible, sanitized and isolated; a later local IPC snapshot recovers',async()=>{
  const h=harness();try{
    h.reply=async action=>{if(action==='module_list')return {modules:[summary()]};throw new Error('SECRET-ANSWER-DO-NOT-LOG');};await h.pull();
    assert.equal(h.host.state.views['server-ops'].state,'failed');assert.equal(h.host.state.views['server-ops'].error,'module_failed');assert(!JSON.stringify(h.host.state).includes('SECRET'));
    h.reply=async()=>{throw new Error('SECRET-IMAGE');};await h.pull();assert.equal(h.host.state.error,'module_unavailable');assert.equal(h.host.state.urgent,0);
    h.reply=null;await h.pull();assert.equal(h.host.state.error,'');assert.equal(h.host.state.urgent,1);
  }finally{h.host.close();}
});

test('diagnostics and action acknowledgements exclude images, answers, names, pairing codes and unknown fields',async()=>{
  const h=harness();try{
    h.list[0].answer='CANARY-ANSWER';h.raw.pairs=[{id:'pair-a',name:'CANARY-PAIR-NAME',code:'123456',expires:700}];h.raw.requests[0].answer='CANARY-ANSWER';h.raw.requests[0].token='CANARY-TOKEN';await h.pull();
    const state=JSON.stringify(h.host.state);assert(state.includes(png));assert(!state.includes('CANARY-ANSWER'));assert(!state.includes('CANARY-TOKEN'));
    const diagnostic=JSON.stringify(h.host.diagnostic());for(const secret of [png,'image','answer','job-a','captcha-a','123456','CANARY','隔离测试代理'])assert(!diagnostic.includes(secret));
    const health=JSON.stringify(require('../ui/app/runtime-health.cjs').snapshot({modules:h.host.state}));for(const secret of [png,'image','answer','123456','CANARY'])assert(!health.includes(secret));
    const fields={module:'server-ops',name:'submit',data:{server:'server-a',id:'captcha-a',revision:1,answer:'CANARY-ANSWER'}};
    assert.equal(await h.host.action('module_action',fields),true);assert.equal(fields.data.answer,'');assert.equal(h.calls.find(([a,f])=>a==='module_action'&&f.name==='submit')[1].data.answer,'CANARY-ANSWER');assert(!JSON.stringify(h.host.diagnostic()).includes('CANARY'));
  }finally{h.host.close();}
});

test('image boundary rejects SVG, URLs, oversized and over-dimension images, and removes terminal images',async()=>{
  for(const image of [
    {image_mime:'image/svg+xml',image_base64:'PHN2Zz4='},
    {image_mime:'image/png',image_base64:'https://example.invalid/picture.png'},
    {image_mime:'image/png',image_base64:Buffer.alloc(256*1024+1).toString('base64')},
    {image_mime:'image/png',image_base64:(()=>{const b=Buffer.from(png,'base64');b.writeUInt32BE(10000,16);return b.toString('base64');})()},
  ]){
    const h=harness();try{h.raw.requests=[request(image)];await h.pull();assert.equal(h.host.state.views['server-ops'].requests[0].image_base64,undefined);assert.equal(h.host.state.views['server-ops'].requests[0].error,'module_image_invalid');}finally{h.host.close();}
  }
  for(const state of ['submitted','verifying','accepted','expired','cancelled','handled_elsewhere']){
    const h=harness();try{h.raw.requests=[request({state})];await h.pull();assert(!JSON.stringify(h.host.state).includes(png));assert.equal(h.host.state.urgent,0);}finally{h.host.close();}
  }
});

test('disable wins over a stale in-flight view, stops content and does not call remote, KVM or clipboard',async()=>{
  const h=harness();let resume;try{
    await h.pull();h.host.focus(true);
    h.reply=async(action,fields)=>{
      if(action==='module_list')return {modules:[summary()]};
      if(action==='module_view')return new Promise(resolve=>{resume=resolve;});
      if(action==='module_config'){h.list[0].enabled=fields.enabled;return {enabled:fields.enabled};}
      return {};
    };
    h.host.update();const stale=h.host.pending;await Promise.resolve();
    await h.host.action('module_config',{module:'server-ops',enabled:false});resume(view());await stale;
    assert.equal(h.host.state.items[0].enabled,false);assert.equal(h.host.state.urgent,0);assert.deepEqual(h.host.state.views,{});assert.equal(h.held(),0);
    assert(!h.calls.some(([a])=>/^(remote_|kvm_|clipboard_)/.test(a)));
  }finally{h.host.close();}
});

test('server revoke removes only that server view; errors and unknown actions never echo submitted answers',async()=>{
  const h=harness();try{
    h.raw.servers.push({id:'server-b',name:'另一个测试代理',online:true,allowed:true});h.raw.requests.push(request({server:'server-b',id:'captcha-b'}));await h.pull();
    // Keep the mutation observable before the next authoritative snapshot.
    h.reply=async action=>action==='module_list'?new Promise(()=>{}):{};
    await h.host.action('module_action',{module:'server-ops',name:'revoke',data:{server:'server-a'}});
    assert.deepEqual(h.host.state.views['server-ops'].servers.map(s=>s.id),['server-b']);assert.deepEqual(h.host.state.views['server-ops'].requests.map(r=>r.server),['server-b']);
    await assert.rejects(h.host.action('module_action',{module:'server-ops',name:'remote_connect',data:{}}),/module_action/);
    h.reply=async()=>{throw new Error('CANARY-ANSWER');};const fields={module:'server-ops',name:'submit',data:{server:'server-b',id:'captcha-b',revision:1,answer:'CANARY-ANSWER'}};
    await assert.rejects(h.host.action('module_action',fields),/^Error: module_failed$/);assert.equal(fields.data.answer,'');
    h.host.shortcut(false);assert.equal(h.host.state.shortcutError,'module_shortcut_unavailable');h.host.shortcut(true);assert.equal(h.host.state.shortcutError,'');
  }finally{h.host.close();}
});

test('close drops sensitive memory and ignores late local IPC completions',async()=>{
  const h=harness();let resume;h.reply=async()=>new Promise(resolve=>{resume=resolve;});
  h.host.start();const pending=h.host.pending;assert.equal(h.timers.size,1);h.host.close();resume({modules:[summary()]});await pending;
  assert.deepEqual(h.host.state.views,{});assert.equal(h.host.state.items.length,0);assert.equal(h.timers.size,0);assert.equal(h.changes.length,0);
});

test('optional queue totals preserve the urgent count beyond the eight returned cards',async()=>{
  const h=harness();try{
    h.raw.requests=Array.from({length:8},(_,i)=>request({id:'captcha-'+i}));h.raw.total_pending=11;h.raw.deferred_count=3;await h.pull();
    assert.equal(h.host.state.urgent,11);assert.equal(h.host.state.views['server-ops'].requests.length,8);assert.equal(h.host.state.views['server-ops'].deferred_count,3);assert.deepEqual(h.notices[0].value,{count:11});
    h.advance(121000);assert.equal(h.host.state.urgent,3);assert.deepEqual(h.expansions.at(-1),[false,false]);
  }finally{h.host.close();}
});

test('offline, missing-image and refresh states cannot submit; external disable releases only module holds',async()=>{
  const h=harness();try{
    h.raw.servers[0].online=false;await h.pull();
    const submit=()=>h.host.action('module_action',{module:'server-ops',name:'submit',data:{server:'server-a',id:'captcha-a',revision:1,answer:'NEVER-SENT'}});
    await assert.rejects(submit(),/server_ops_offline/);assert(!h.calls.some(([a])=>a==='module_action'));
    h.raw.servers[0].online=true;h.raw.requests=[request({image_base64:undefined})];await h.pull();await assert.rejects(submit(),/module_image_invalid/);
    h.raw.requests=[request({state:'refreshed',image_base64:undefined})];await h.pull();await assert.rejects(submit(),/server_ops_handled/);
    h.externalHold(1);h.host.focus(true);h.list[0].enabled=false;h.list[0].state='disabled';await h.pull();assert.equal(h.held(),0);assert.equal(h.host.state.urgent,0);assert.deepEqual(h.host.state.views,{});assert.equal(h.expansions.some(([open])=>!open),false);
  }finally{h.host.close();}
});

test('unknown server error codes and notification failures remain visible without exposing raw exceptions',async()=>{
  const h=harness();try{
    h.host.notify=()=>{throw new Error('PRIVATE-NOTIFICATION-ERROR');};await h.pull();assert.equal(h.host.state.error,'module_notification_failed');assert.equal(h.host.state.urgent,1);assert(!JSON.stringify(h.host.state).includes('PRIVATE'));
    h.reply=async action=>{if(action==='module_list')return {modules:[summary()]};if(action==='module_view')return view();throw new Error('server_ops_unrecognised_new_code');};
    await assert.rejects(h.host.action('module_action',{module:'server-ops',name:'refresh',data:{server:'server-a',id:'captcha-a',revision:1}}),/^Error: server_ops_failed$/);
  }finally{h.host.close();}
});

test('builtin renderer bundles without runtime imports and renders real empty/permission/request states',()=>{
  const esbuild=require('esbuild'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
  const result=esbuild.buildSync({entryPoints:[path.resolve(__dirname,'../modules/index.ts')],bundle:true,write:false,platform:'node',format:'cjs',external:['react','react/*'],logLevel:'silent'});
  const compiled=new Module(path.join(__dirname,'in-memory-module-renderer.cjs'),module);compiled.filename=path.join(__dirname,'in-memory-module-renderer.cjs');compiled.paths=module.paths;compiled._compile(result.outputFiles[0].text,compiled.filename);
  const registered=compiled.exports.builtinModules;assert.deepEqual(registered.map(m=>m.id),['server-ops']);
  const sdk={moduleFocus:async()=>({ok:true,result:true}),action:async()=>({ok:true,result:{}})},props={summary:summary(),view:view({servers:[],requests:[]}),sdk,focusRequest:0,report:()=>{}};
  const empty=renderToStaticMarkup(React.createElement(registered[0].Expanded,props));assert(empty.includes('尚未接入服务器'));assert(!empty.includes('data-answer'));assert(!empty.includes('<img'));
  const settings=renderToStaticMarkup(React.createElement(registered[0].Settings,props));assert(settings.includes('两端核对六位码'));assert(settings.includes('服务器邀请码'));assert(settings.includes('系统通知'));assert(settings.includes('全局快捷键'));
  const active=renderToStaticMarkup(React.createElement(registered[0].Expanded,{...props,view:view({requests:[request({expires:Math.floor(Date.now()/1000)+600})]})}));assert(active.includes('data:image/png;base64,'));assert(active.includes('data-answer'));assert(active.includes('<form'));assert(active.includes('autoComplete="off"'));assert(!active.includes('autofocus'));assert(!active.includes('fullscreen'));
  assert(active.includes('输入剩余'));
  const expires=Date.now()/1000+90;
  const jobs=Array.from({length:64},(_,i)=>({server:'server-a',job_id:'a'+i,job_name:'background-job-'+i,state:'running',updated_at:expires}));
  const crowded=renderToStaticMarkup(React.createElement(registered[0].Expanded,{...props,view:view({jobs,requests:[
   request({id:'expired',state:'expired'}),request({id:'unavailable',server:'offline',expires}),request({id:'ready',expires,job_name:'Ready for manual entry'})
  ]})}));
  assert.match(crowded,/<article[^>]*data-actionable="true"[^>]*>[\s\S]*?<strong>Ready for manual entry<\/strong>/);
  assert(crowded.indexOf('data-answer')<crowded.indexOf('data-attachment-jobs'));
  assert.match(crowded,/<details[^>]*data-attachment-jobs[^>]*><summary>[\s\S]*background-job-63[\s\S]*<\/details>/);
  assert.doesNotMatch(crowded,/<details[^>]*\bopen\b/);
  const feed={id:'feed-a',allowed:true,online:true,manualEnabled:true,manualOnline:true,name:'Configured locally',websiteOrigin:'https://trusted.invalid:8443'};
  const renderFeed=(sources,requests)=>renderToStaticMarkup(React.createElement(registered[0].Expanded,{...props,view:view({servers:sources,requests})}));
  const named=renderFeed([feed,{...feed,id:'feed-b',name:'Another source',websiteOrigin:'https://other.invalid'}],[request({server:'feed-a',expires,job_name:'Untrusted task title'}),request({server:'feed-b',expires,job_name:'Untrusted task title'})]);
  const origin=named.match(/<p data-verification-source[^>]*>(.*?)<\/p>/s)?.[1];
  assert(origin.includes('Configured locally')&&origin.includes('https://trusted.invalid:8443'));assert(!/Untrusted|Another|other.invalid/.test(origin));
  for(const [properties,state] of [[{manualEnabled:false,manualOnline:false},'read-only'],[{manualOnline:false},'offline']]){
   const noManual=renderFeed([{...feed,...properties}],[]);assert(noManual.includes('data-verification-connection="'+state+'"'));assert(!noManual.includes('当前没有待处理'));
  }
  assert(renderFeed([feed],[]).includes('当前没有待处理'));
  const renderRequest=extra=>renderToStaticMarkup(React.createElement(registered[0].Expanded,{...props,view:view({requests:[request(extra)]})}));
  const refreshing=renderRequest({state:'refreshed',expires:Date.now()/1000+30});
  assert(refreshing.includes('获取等待剩余'));assert(!refreshing.includes('输入剩余'));assert(!refreshing.includes('<img'));
  const timedOut=renderRequest({state:'expired',refresh_timed_out:true,expires:Date.now()/1000-1});
  assert(timedOut.includes('获取新验证码超时'));assert(timedOut.includes('网站没有返回新验证码'));assert(timedOut.includes('data-refresh-challenge'));assert(!timedOut.includes('<img'));
  const elsewhere=renderToStaticMarkup(React.createElement(registered[0].Expanded,{...props,view:view({requests:[request({state:'handled_elsewhere',expires:Date.now()/1000+30,image_base64:undefined})]})}));assert(elsewhere.includes('已由其他客户端处理'));assert(!elsewhere.includes('data-answer'));assert(!elsewhere.includes('<img'));
  const offline=renderToStaticMarkup(React.createElement(registered[0].Expanded,{...props,view:view({deferred_count:3,servers:[{id:'server-a',name:'隔离代理',online:false,allowed:true}],requests:[request({expires:Math.floor(Date.now()/1000)+600})]})}));assert(offline.includes('连接恢复前无法提交或换图'));assert(offline.includes('还有 3 项请求'));assert.match(offline,/<input[^>]*data-answer[^>]*disabled=""/);
});

test('offline revocation clears local data and explicitly reports unconfirmed server revocation',async()=>{
  const h=harness();try{
    await h.pull();
    h.reply=async action=>action==='module_list'?new Promise(()=>{}):{revoked:true,remote_confirmed:false};
    await assert.rejects(h.host.action('module_action',{module:'server-ops',name:'revoke',data:{server:'server-a'}}),/server_ops_revoke_pending/);
    assert.equal(h.host.state.views['server-ops'].servers.length,0);
    assert.equal(h.host.state.views['server-ops'].requests.length,0);
  }finally{h.host.close();}
});

test('attachment progress is bounded, sanitized and not included in diagnostics',async()=>{
 const h=harness();try{
  h.raw.jobs=[{server:'server-a',job_id:'job-a',job_name:'Private job',state:'running',updated_at:100,secret:'CANARY'}, {state:'arbitrary'}];
  await h.pull();const jobs=h.host.state.views['server-ops'].jobs;assert.equal(jobs.length,1);assert.equal(jobs[0].state,'running');assert(!JSON.stringify(jobs).includes('CANARY'));assert(!JSON.stringify(h.host.diagnostic()).includes('Private job'));
 }finally{h.host.close();}
});

test('owned challenge assistant stops at two leases and ignores unauthorized or stale images',async()=>{
 const {CaptchaAssistant}=require('../ui/app/captcha-assistant.cjs');
 const h=harness();let calls=0;
 h.raw.requests=[request({auto_allowed:true,auto_attempts:0})];
 h.reply=async(action,fields)=>{
  if(action==='module_list')return {modules:h.list};if(action==='module_view')return structuredClone(h.raw);
  const r=h.raw.requests[0];
  if(fields.name==='auto_claim'){assert(r.auto_attempts<2);r.auto_attempts++;r.state='recognizing';}
  if(fields.name==='auto_release')r.state='pending';
  return true;
 };
 const ai=new CaptchaAssistant({host:h.host,kimi:{status:()=>({configured:true}),recognize:async()=>{calls++;throw Error('kimi_response');}},now:()=>100000});
 try{
  for(let i=0;i<5;i++){await h.pull();ai.update(h.host.state);await ai.pending;await h.host.pending;}
  assert.equal(calls,2);assert.equal(h.raw.requests[0].auto_attempts,2);
  h.raw.requests=[request({auto_allowed:false})];await h.pull();ai.update(h.host.state);await ai.pending;assert.equal(calls,2);
  h.raw.requests=[request({auto_allowed:true,id:'old',expires:99})];await h.pull();ai.update(h.host.state);await ai.pending;assert.equal(calls,2);
 }finally{ai.close();h.host.close();}
});
