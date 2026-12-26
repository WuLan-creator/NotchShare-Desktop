'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {list,observe,choose,validate,hour}=require('../ui/app/site-alerts.cjs');
const {snapshot}=require('../ui/app/site-v2-contract.cjs');
const time=Date.parse('2026-09-10T10:00:00Z');
const item={id:'worker',name:'Alpha',state:'error',attention:'failure',checks:2,reason:'Not a credential',incident_id:'event1'};
function setup(config={episodes:[]}) {
 const r={config,incidents:new Map(),recovered:new Map()};
 const save=part=>Object.assign(r.config,part);
 return {r,run:(status,at=time)=>{observe(r,{status},at,save);validate(r.config.episodes);return list(r,at);},
   decide:(id,mode,at=time)=>choose(r,id,mode,at,save),list:at=>list(r,at)};
}
test('real incidents are not multiplied by polls, 304s, overnight restarts or old snapshots',()=>{
 const env=setup();
 const [n]=env.run([item]);
 assert.equal(n.count,2);assert.equal(n.archived,false);
 for(let i=0;i<250;i++)assert.equal(env.run([item],time+i)[0].id,n.id);
 assert.equal(env.list(time+hour)[0].archived,true);
 const reload=setup(JSON.parse(JSON.stringify(env.r.config)));
 assert.equal(reload.run([item],time+hour+1)[0].silent,true);
 assert.equal(reload.list(time+2*hour)[0].archived,true);
 assert.equal(JSON.stringify(env.r.config).includes(item.reason),false);
 assert.equal(env.run([{...item,state:'unknown',attention:'detail'}]).length,0);
 assert.equal(env.run([{...item,attention:'critical'}],time+hour)[0].archived,false);
});
test('noisy partial results remain in diagnostics, migration suppresses old faults without suppressing interactive work',()=>{
 const env=setup({});
 assert.equal(env.run([item])[0].archived,true);
 assert.equal(env.run([{...item,attention:'action'}])[0].archived,false);
 assert.equal(env.run([{...item,attention:'detail'}]).length,0);
 const [n]=env.run([{...item,incident_id:'event2'}]);
 assert.equal(n.archived,false);
 env.decide(n.id,'ack');
 assert.equal(env.run([{...item,incident_id:'event2'}])[0].archived,true);
 assert.throws(()=>env.decide(n.id,'forever'));
 assert.equal(env.run([{...item,state:'ok',attention:'healthy'}])[0].silent,true);
 assert.equal(env.run([item])[0].archived,false);
});
test('only matching shared failures group, snoozing never hides independent tasks',()=>{
 const a={...item,group_id:'batch1'},b={...a,id:'b'},c={...item,id:'c',attention:'action',action_path:'/review'};
 const env=setup();
 const [n,task]=env.run([a,b,c]);
 assert.equal(n.related,2);assert.ok(task);
 env.decide(n.id,'hour');
 assert.deepEqual(env.list(time+10).filter(v=>!v.archived).map(v=>v.id),[task.id]);
 assert.deepEqual(env.list(time+hour).map(v=>v.archived),[false,true]);
 env.decide(n.id,'tomorrow');
 const d=new Date(env.list(time)[0].mutedUntil);assert.equal(d.getHours(),9);
 assert.equal(d.getMinutes(),0);assert.ok(d.getTime()>time);
 env.decide(n.id,'resume',time+2*hour);
 assert.equal(env.list(time+2*hour)[0].archived,false);
});
test('v2 optional evidence fields are validated, never interpreted as rich content',()=>{
 const raw=status=>({schema:'notchshare.site.v2',site:{name:'QA'},status:[status],observed_at:new Date(time).toISOString(),ttl_seconds:60});
 assert.equal(snapshot(raw(item),{now:time}).status[0].checks,2);
 for(const bad of [{attention:'urgent'},{incident_id:'<img>'},{group_id:'__proto__'}])
   assert.throws(()=>snapshot(raw({...item,...bad}),{now:time}),/invalid_snapshot/);
});
