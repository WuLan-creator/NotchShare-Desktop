'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {row,snap,step,cross,normalize,valid,complete,edges}=require('../ui/app/screen-layout.mjs');
const {Kvm}=require('../ui/app/kvm.cjs');
const ids=['windows','uos','mac'], screens=row(ids);

test('desktop geometry handles all six source/target directions, offsets and offline gaps',()=>{
  for(const source of ids)for(const destination of ids.filter(t=>t!==source)){
    for(const [direction,x,y] of [['left',-160,-20],['right',160,20],['top',-40,-100],['bottom',40,100]]){
      const tiles=[{id:source,x:0,y:0},{id:destination,x,y}];
      assert.ok(valid(tiles));
      const point={x:32768,y:32768};
      const next=cross(tiles,source,[destination],direction,point);
      assert.equal(next.id,destination);
      const back=cross(tiles,destination,[source],{top:'bottom',bottom:'top',left:'right',right:'left'}[direction],next.point);
      const axis=y===100||y===-100?'x':'y';
      assert.equal(back.id,source);assert.ok(Math.abs(back.point[axis]-point[axis])<=1);
      assert.equal(cross(tiles,source,[],direction,point),undefined);
    }
  }
  assert.equal(cross(screens,'windows',['mac'],'right',{y:1}),undefined);
  const fork=[{id:'a',x:0,y:0},{id:'b',x:160,y:-50},{id:'c',x:160,y:50}];
  assert.equal(cross(fork,'a',['b','c'],'right',{y:32767}).id,'b');
  assert.equal(cross(fork,'a',['b','c'],'right',{y:32768}).id,'c');
  assert.equal(cross(fork,'a',['b'],'right',{y:65535}),undefined);
  assert.equal(edges(fork,'c',['a','b']).length,2);
});
test('drag, swap, keyboard movement and additions preserve connectivity',()=>{
  assert.ok(!valid([...screens,{id:'bad',x:480,y:100}]));
  assert.ok(!valid([...screens,{id:'overlap',x:479,y:50}]));
  assert.ok(!valid([...screens,{id:'mac',x:480,y:0}]));
  assert.ok(!valid([{id:'x',x:Infinity,y:0}]));
  const up=snap(screens,'mac',0,-101);
  assert.deepEqual(up[2],{id:'mac',x:0,y:-100});
  const shift=snap(screens,'mac',320,44);
  assert.equal(shift[2].y,40);assert.ok(valid(shift,ids));
  assert.deepEqual(step(screens,'mac','left').map(t=>t.x),[0,320,160]);
  assert.deepEqual(complete(up,ids.concat('tablet'))[3],{id:'tablet',x:320,y:100});
  let trial=screens;
  for(let i=0;i<250;i++){
    trial=normalize(snap(trial,ids[i%3],(i*61)%730-200,(i*223)%421-140));
    assert.ok(valid(trial,ids));
  }
});

function fixture(){
  const calls=[],commands=[];let counter=0;
  const core={desktopWake:true,async call(action,fields){
    calls.push({action,fields});
    if(action==='kvm_begin')return {width:1024,height:640,session:'lease-'+ ++counter,scale:1};
    if(action==='kvm_poll')return {enabled:true,active:true,sending:true};
    return {};
  }};
  const k=new Kvm({core,ownership:()=>false,native:()=>({
    ready:Promise.resolve({width:1600,height:900}),send:v=>commands.push(v),stop:()=>{}
  })});
  const routes={local:ids[0],screens,peers:ids.slice(1),available:ids.slice(1)};
  const start=()=>k.configure(true,ids[1],'duplex','right',routes);
  const move=(dx,dy=0)=>k.event({event:'move',dx,dy});
  return {k,core,start,move,routes,calls,commands};
}
const turn=()=>new Promise(done=>setImmediate(done));
test('one physical source hands off A to B to C to B to A, never broadcasting or recapturing',async()=>{
  const {k,start,move,calls,commands}=fixture();
  try{
    await start();await k.start({side:'right',x:65535,y:45000});
    assert.equal(k.state.target,'uos');assert.equal(k.motion.y,45000);
    move(1024);move(45);await turn();
    assert.equal(k.state.target,'mac');
    move(-45);await turn();assert.equal(k.state.target,'uos');
    move(-1024);move(-45);await turn();assert.equal(k.state.active,false);
    assert.deepEqual(commands.at(-1),{op:'release',point:{x:65535,y:45000}});
    assert.equal(commands.filter(v=>v.op==='capture').length,1);
    assert.deepEqual(calls.filter(c=>['kvm_begin','kvm_local'].includes(c.action)).map(c=>c.fields?.peer||c.action),['uos','kvm_local','mac','kvm_local','uos','kvm_local']);
  }finally{k.close();}
});
test('handoff waits for all buttons up, does not forward early keys and fails back to local on denial',async()=>{
  const {k,core,start,move,calls,commands}=fixture();
  try{
    await start();await k.start({side:'right',y:20000});
    const key=down=>k.event({event:'input',value:{type:'button',code:1,down}});
    key(true);move(1024);move(60);assert.equal(k.state.target,'uos');
    const call=core.call.bind(core);core.call=async(a,f)=>{if(a==='kvm_begin')throw Error('kvm_busy');return call(a,f);};
    key(false);move(60);key(true);await turn();
    assert.equal(k.state.active,false);assert.equal(k.state.error,'kvm_busy');
    assert.equal(commands.at(-1).op,'release');
    assert.deepEqual(calls.find(v=>v.action==='kvm_frame').fields.events.filter(e=>e.type==='button').map(e=>e.down),[true,false]);
  }finally{k.close();}
});
test('an escape during a delayed crossing invalidates the new destination',async()=>{
  const {k,core,start,move,commands}=fixture();
  try{
    await start();await k.start({side:'right',y:1});
    let finish;const call=core.call.bind(core);
    core.call=async(a,f)=>a==='kvm_begin'?new Promise(done=>{finish=done;}):call(a,f);
    move(1024);move(41);await turn();assert.equal(typeof finish,'function');
    k.event({event:'exit'});finish({width:1,height:1,session:'late'});await turn();
    assert.equal(k.state.active,false);assert.equal(commands.at(-1).op,'release');
  }finally{k.close();}
});
