'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Kvm,Pointer,append}=require('../ui/app/kvm.cjs');
test('Windows native wheel keeps substeps per axis, bounds single events and resets on release', {skip:process.platform!=='win32'}, () => {
  const path=require('node:path'),{execFileSync}=require('node:child_process');
  const powershell=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const run=`
    $ErrorActionPreference='Stop'
    Add-Type -ReferencedAssemblies System.Windows.Forms,System.Web.Extensions -TypeDefinition ([IO.File]::ReadAllText($env:NOTCH_KVM_TEST_SOURCE))
    $wheel=[NotchWheelAccumulator]::new()
    if (@($wheel.Consume($false,50)).Count) { throw 'partial vertical step' }
    if (@($wheel.Consume($true,90)).Count) { throw 'axis mixing' }
    if (($wheel.Consume($false,75) -join ',') -ne '1') { throw 'partial step lost' }
    if (($wheel.Consume($true,-2490) -join ',') -ne '-8,-8,-4') { throw 'out of range' }
    $null=@($wheel.Consume($false,100))
    $wheel.Reset()
    if (@($wheel.Consume($false,20)).Count) { throw 'stale scroll' }
  `;
  execFileSync(powershell,['-NoProfile','-NonInteractive','-Command',run],{
    env:{...process.env,NOTCH_KVM_TEST_SOURCE:path.resolve(__dirname,'../ui/app/kvm-native.cs')},windowsHide:true,
  });
});
test('pointer maps differing desktop scale without losing fractional displacement',()=>{
  const p=new Pointer(3840,2160,'right',2);p.move(.25,0);p.move(.25,0);assert.equal(p.x,1);p.move(99.5,0);assert.equal(p.x,200);
});
test('motion continues while reliable key ACK remains pending',async()=>{
  const f=fixture();let unblock;const original=f.core.call;
  f.core.call=async(a,b)=>{if(a==='kvm_frame')return new Promise(r=>{unblock=r;});return original(a,b);};
  try{await f.k.configure(true,'paired');await f.k.start();f.k.event({event:'move',dx:20,dy:0});await f.k.tick();await new Promise(r=>setImmediate(r));assert.ok(unblock);f.k.event({event:'move',dx:20,dy:0});await f.k.tick();await new Promise(r=>setImmediate(r));assert.ok(f.calls.filter(v=>v[0]==='kvm_motion').length>=2);assert.equal(f.k.pointer.x,40);unblock({});}finally{f.k.close();}
});
test('KVM pointer covers whole target and needs deliberate push at return edge',()=>{
  const p=new Pointer(3840,2160,'right');let r=p.move(3839,1079.5);assert.deepEqual(r.event,{type:'move',x:65535,y:65535});assert.equal(r.leave,false);
  r=p.move(-3839,-2159);assert.equal(r.event.x,0);assert.equal(r.event.y,0);assert.equal(r.leave,false);
  assert.equal(p.move(-20,0).leave,false);assert.equal(p.move(-20,0).leave,true);
  const left=new Pointer(1920,1080,'left');assert.equal(left.move(20,0).leave,false);assert.equal(left.move(20,0).leave,true);
});
test('KVM motion coalesces but preserves button ordering and refuses congestion',()=>{
  const q=[];for(let i=0;i<1000;i++)append(q,{type:'move',x:i,y:0});assert.equal(q.length,1);assert.equal(q[0].x,999);
  append(q,{type:'button',code:1,down:true});append(q,{type:'move',x:1,y:0});assert.equal(q.length,3);
  assert.throws(()=>{for(let i=0;i<70;i++)append(q,{type:'key',code:1,down:true});},/kvm_limit/);
});
function fixture(){
  let listener,helper;const calls=[],commands=[];
  const core={async call(a,f){calls.push([a,f]);if(a==='kvm_begin')return {width:1920,height:1080,session:'generated'};if(a==='kvm_poll')return {enabled:true,active:false,events:[]};return {};}};
  const k=new Kvm({core,ownership:()=>false,native:event=>{listener=event;helper={ready:Promise.resolve({width:2560,height:1440}),send:v=>commands.push(v),stop:()=>commands.push({op:'stopped'})};return helper;}});
  return {k,core,calls,commands,event:v=>listener(v)};
}
test('lost simultaneous entry leaves duplex sharing enabled',async()=>{
  const f=fixture(),original=f.core.call;
  f.core.call=async(a,b)=>{if(a==='kvm_begin')throw Error('kvm_superseded');return original(a,b);};
  try{
    await f.k.configure(true,'paired','duplex');
    f.event({event:'enter'});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.k.state.enabled,true);
    assert.equal(f.k.state.active,false);
    assert.equal(f.k.state.error,'');
  }finally{await f.k.close();}
});
test('receiver never captures or recentres and pause stops native adapter',async()=>{
  const f=fixture();try{await f.k.configure(true,'paired','receive','right');await f.k.tick();f.event({event:'enter'});await new Promise(r=>setImmediate(r));assert.equal(f.calls.some(v=>v[0]==='kvm_begin'),false);assert.equal(f.commands.some(v=>v.op==='capture'),false);await f.k.pause();assert.equal(f.commands.at(-1).op,'stopped');}finally{f.k.close();}
});
test('source captures only after permission then return releases before ending session',async()=>{
  const f=fixture();try{await f.k.configure(true,'paired','send','right');await f.k.start();assert.equal(f.k.state.active,true);assert.equal(f.commands.at(-1).op,'capture');f.event({event:'move',dx:-45,dy:0});await new Promise(r=>setImmediate(r));assert.equal(f.k.state.active,false);assert.equal(f.commands.at(-1).op,'release');assert.ok(f.calls.some(v=>v[0]==='kvm_end'));}finally{f.k.close();}
});
test('old KVM ownership and late begin response cannot seize local pointer',async()=>{
  const f=fixture();f.k.ownership=()=>true;await assert.rejects(f.k.configure(true,'paired'),/kvm_legacy_owner/);assert.equal(f.commands.length,0);f.k.ownership=()=>false;await f.k.configure(true,'paired');let release;f.core.call=async a=>a==='kvm_begin'?new Promise(r=>{release=r;}):{};
  const start=f.k.start();await f.k.pause();release({width:1920,height:1080});await start;assert.equal(f.k.state.active,false);assert.equal(f.commands.some(v=>v.op==='capture'),false);f.k.close();
});

test('missing input frame ACK or sustained quality rejection still releases capture',async()=>{
  for(const error of ['kvm_timeout','kvm_network_quality']){
    const f=fixture(),call=f.core.call.bind(f.core);
    f.core.call=async(action,fields)=>{if(action==='kvm_frame')throw Error(error);return call(action,fields);};
    try{
      await f.k.configure(true,'paired','duplex');await f.k.start();
      assert.equal(f.commands.at(-1).op,'capture');
      f.k.flushKeys();await f.k.frame;
      assert.equal(f.k.state.error,error);assert.equal(f.k.state.active,false);
      assert.equal(f.k.state.enabled,false);assert.deepEqual(f.commands.slice(-2).map(v=>v.op),['release','stopped']);
    }finally{f.k.close();}
  }
});
