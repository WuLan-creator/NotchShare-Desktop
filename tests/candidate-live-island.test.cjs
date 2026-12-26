'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Island}=require('../ui/app/island.cjs');
const {Widgets}=require('../ui/app/widget-state.cjs');
function harness(animated=true,reduce=false){
  let now=10000,seq=0,bounds,cursor={x:960,y:10};const pending=new Map(),frames=[],events=[];
  const clock={now:()=>now,set:(fn,ms)=>{const id=++seq;pending.set(id,{at:now+ms,fn});return id;},clear:id=>pending.delete(id)};
  const display={bounds:{x:0,y:0,width:1920,height:1080},workArea:{x:0,y:0,width:1920,height:1040}};
  const island=new Island({window:{getBounds:()=>bounds,setBounds:r=>{bounds={...r};frames.push({...r});}},screen:{getPrimaryDisplay:()=>display,getDisplayNearestPoint:()=>display,getCursorScreenPoint:()=>cursor},file:path.join(os.tmpdir(),'nonexistent-live-island-placement.json'),changed:e=>events.push({expanded:e,motion:{...island.motion}}),passive:true,animated,reducedMotion:()=>reduce,clock});
  return {island,frames,events,pending,get bounds(){return bounds;},cursor:p=>cursor=p,advance(ms){const until=now+ms;for(;;){const next=[...pending].sort((a,b)=>a[1].at-b[1].at)[0];if(!next||next[1].at>until)break;now=next[1].at;pending.delete(next[0]);next[1].fn();}now=until;},close:()=>island.close()};
}
test('expand and collapse traverse intermediate native rectangles and stop at the exact compact shape',()=>{
  const h=harness();try{h.island.set(true);assert.equal(h.bounds.height,40);assert(h.island.motion.active);h.advance(80);assert(h.bounds.height>40&&h.bounds.height<244);h.advance(500);assert.equal(h.bounds.height,244);assert.equal(h.bounds.width,440);assert(!h.island.motion.active);const first=h.frames.length;h.island.set(false);h.advance(80);assert(h.bounds.height>40&&h.bounds.height<244);h.advance(500);assert.deepEqual(h.bounds,{x:855,y:0,width:210,height:40});assert(h.frames.slice(first).some(v=>v.height>40&&v.height<244));assert.equal(h.pending.size,0);}finally{h.close();}
});
test('reversing a morph cancels its old endpoint and preserves the current rectangle',()=>{
  const h=harness();try{h.island.set(true);h.advance(80);h.island.set(false);h.advance(48);const from={...h.bounds};h.island.set(true);assert.deepEqual(h.bounds,from);const oldEvents=h.events.length;h.advance(600);assert.equal(h.bounds.height,244);assert(!h.events.slice(oldEvents).some(e=>e.expanded===false));assert.equal(h.pending.size,0);h.island.set(false);h.close();assert.equal(h.pending.size,0);}finally{h.close();}
});
test('reduced motion goes straight to the endpoint without leaving animation timers',()=>{
  const h=harness(true,true);try{h.island.set(true);assert.equal(h.bounds.height,244);assert.equal(h.pending.size,0);h.island.set(false);assert.equal(h.bounds.height,40);}finally{h.close();}
});
test('a shorter page keeps a pointer on its former bottom tabs until genuine exit',()=>{
  const h=harness(false);try{h.island.set(true);h.island.page('server');h.cursor({x:960,y:402});h.island.hover();h.island.page('home');h.advance(10000);h.island.hover();assert(h.island.expanded,'shrinking beneath the cursor must not be a mouse leave');assert(h.island.navigationRegion);h.cursor({x:960,y:180});h.island.hover();assert.equal(h.island.navigationRegion,null);h.cursor({x:300,y:700});h.island.hover();h.advance(300);h.island.hover();assert(!h.island.expanded);}finally{h.close();}
});
test('local note and paused timer persist without being copied into runtime diagnostics',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ns-live-widgets-'));try{const a=new Widgets(dir);a.save({note:'PRIVATE-NOTE',timer:{deadline:0,remaining:30000,completed:false}});const b=new Widgets(dir);assert.equal(b.read().note,'PRIVATE-NOTE');assert.equal(b.read().timer.remaining,30000);const {snapshot}=require('../ui/app/runtime-health.cjs');assert(!JSON.stringify(snapshot({widgets:b.read()})).includes('PRIVATE-NOTE'));for(const value of [{note:'x'.repeat(4001)},{command:'anything'},{timer:{deadline:Date.now()+48*3600000,remaining:0,completed:false}}])assert.throws(()=>b.save(value),/invalid_request/);}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('wall-clock timer completion survives an app restart and notifies exactly once',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ns-live-timer-'));try{const a=new Widgets(dir);a.save({timer:{deadline:Date.now()+10000,remaining:10000,completed:false}});const stored=JSON.parse(fs.readFileSync(a.file,'utf8'));stored.timer.deadline=Date.now()-1;fs.writeFileSync(a.file,JSON.stringify(stored));let notifications=0;const b=new Widgets(dir,()=>notifications++);assert(b.read().timer.completed);b.read();assert.equal(notifications,1);const c=new Widgets(dir,()=>assert.fail('completed timer must not notify again'));assert(c.read().timer.completed);}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('missing server telemetry is unsupported rather than a fabricated zero sample',()=>{
  const {telemetry}=require('../ui/app/server-telemetry.cjs');assert.deepEqual(telemetry(undefined),{status:'unsupported',received_at:null,sample:null});assert.equal(telemetry({status:'ok',sample:{version:42}}).status,'unsupported');
});
test('telemetry keeps only bounded typed resource fields and drops unknown private payloads',()=>{
  const {telemetry}=require('../ui/app/server-telemetry.cjs');const raw={status:'stale',received_at:10,private:'PRIVATE-RAW',sample:{version:1,api_token:'PRIVATE-TOKEN',memory:{total_bytes:1024,available_bytes:512,used_bytes:512,used_percent:50,secret:'PRIVATE-MEMORY'},cpu_percent:null,disks:[null,...Array.from({length:60},()=>({mount:'/',total_bytes:100,used_bytes:80,available_bytes:20,used_percent:80,token:'PRIVATE-DISK'}))],projects:[null,{id:'web',name:'Web',source:'systemd',state:'running',command:'PRIVATE-COMMAND'}],errors:['telemetry_unavailable','PRIVATE-ERROR']}};const safe=telemetry(raw);assert.equal(safe.status,'stale');assert.equal(safe.sample.cpu_percent,null);assert.equal(safe.sample.memory.used_percent,50);assert.equal(safe.sample.disks.length,32);assert.equal(safe.sample.projects.length,1);assert(!JSON.stringify(safe).includes('PRIVATE-'));assert.equal(safe.sample.projects[0].state,'running');
});
test('the real compact renderer shows server memory and disk, with urgent activity taking priority',()=>{
  const esbuild=require('esbuild'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server'),vm=require('node:vm');
  const result=esbuild.buildSync({entryPoints:[path.resolve(__dirname,'../ui/island/live-widgets.tsx')],bundle:true,write:false,platform:'node',format:'cjs',external:['react','react/*'],logLevel:'silent'});
  const module={exports:{}};vm.runInNewContext(result.outputFiles[0].text,{module,exports:module.exports,require,window:{notchCandidate:{}},setInterval,clearInterval});
  const state={peers:[],transfers:[],modules:{urgent:0,views:{'server-ops':{servers:[{allowed:true,online:true,telemetry:{status:'ok',sample:{memory:{used_percent:83},disks:[{mount:'/',used_percent:31}]}}}]}}}};
  const render=s=>renderToStaticMarkup(React.createElement(module.exports.Glance,{state:s,now:0}));
  assert.match(render(state),/内存.*83%/);assert.match(render(state),/磁盘.*31%/);
  const urgent=render({...state,modules:{...state.modules,urgent:2}});assert(urgent.includes('待验证'));assert(!urgent.includes('83%'));
  assert(render({expanded:true}).includes('glance-clock'),'startup snapshots must not crash the compact renderer');
});
