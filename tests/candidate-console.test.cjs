'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
const {EventEmitter}=require('node:events');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {ConsoleHost}=require('../ui/app/console-host.cjs');
const {Remote}=require('../ui/app/remote.cjs');
const {DesktopSession,viewport,lengthBytes}=require('../ui/app/desktop-session.cjs');
const {attachDesktop}=require('../ui/app/core-client.cjs');
const peer='a'.repeat(64),id='2'.repeat(32);
const permit={id,peer,interactive:true,state:'waiting',engine:'desktop-v1'};
function fixture(t,platform='darwin'){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'notch-requests-'));
  const calls=[],keys=[],trace=[];
  const state={incoming:[permit],grants:[peer],controller:null};
  const core={
    async call(name,args){calls.push([name,args]);return name==='remote_status'?state:{};},
    async attachDesktop(i,p){
      assert.equal(i,id);assert.equal(p,peer);trace.push('bind');
      return {destroy(){trace.push('disconnect');}};
    }
  };
  const permissions={desktop:false,async refresh(){trace.push('preflight');}};
  const options={core,directory,permissions:platform==='darwin'?permissions:null,platform,
    input(event){trace.push('native');state.event=event;return {ready:Promise.resolve({}),
      send:v=>keys.push(v),query:async()=>({}),stop:async()=>{trace.push('release');}};},
    media({onStop}){trace.push('media');return {start:async()=>({width:10,height:10}),
      stop(){trace.push('stop');onStop('');}};},
    transport(value){state.stream=value;return {stop(){value.end('');}};}
  };
  const host=new ConsoleHost(options);
  t.after(async()=>{await host.close();
    if(path.dirname(directory)===os.tmpdir()&&path.basename(directory).startsWith('notch-requests-'))
      fs.rmSync(directory,{recursive:true,force:true});
  });
  return {core,host,options,permissions,calls,keys,trace,state};
}
test('no console registration, capture, grants or input before opt-in and approval',async t=>{
  const {host,trace,keys,permissions,calls}=fixture(t);
  await host.initialize();assert.equal(host.enabled,false);
  assert.deepEqual(calls,[]);assert.deepEqual(trace,[]);
  await assert.rejects(host.accept(id),/remote_local_required/);
  await assert.rejects(host.set(true),/remote_mac_access/);
  assert.deepEqual(calls,[]);assert.deepEqual(keys,[]);
  permissions.desktop=true;await host.set(true);
  assert.deepEqual(calls,[['remote_stream_host',{ready:true}]]);
  assert.equal(trace.includes('media'),false);
  await assert.rejects(host.accept('stale'),/remote_expired/);
  assert.equal(trace.includes('media'),false);
  assert.deepEqual(JSON.parse(fs.readFileSync(host.file,'utf8')),{acceptRequests:true});
});
test('each request is rechecked and accepted only once, then local input or lock tears down',async t=>{
  const {host,state,calls,trace,permissions,keys}=fixture(t);
  permissions.desktop=true;await host.set(true);
  await host.accept(id);await assert.rejects(host.accept(id),/remote_busy/);
  assert.deepEqual(trace.slice(-3),['native','media','bind']);
  state.stream.apply([{type:'move',x:100,y:0}]);
  assert.ok(keys.some(c=>c.op==='apply'&&c.session===id&&c.events.length===1));
  state.event({event:'local'});await host.closing;
  assert.equal(keys.at(-1).op,'release');assert.equal(host.active,null);
  assert.equal(calls.filter(([n])=>n==='remote_end_desktop').length,1);
  await host.accept(id);await host.lock(true);
  assert.equal(host.ready,false);assert.equal(host.active,null);
  assert.deepEqual(calls.at(-1),['remote_stream_host',{ready:false}]);
  assert.throws(()=>state.stream.apply([]),/remote_expired/);
  await host.lock(false);assert.ok(host.ready);
  permissions.desktop=false;await assert.rejects(host.accept(id),/remote_mac_access/);
  assert.equal(host.ready,false);
  assert.equal(trace.filter(s=>s==='media').length,2);
});
test('native host cannot reuse X11 or RDP grants or override a locked desktop',async t=>{
  const {host,options,calls,state,trace}=fixture(t,'win32');
  const controller=new Remote({...options,consoleHost:host,attention(){},hold(){},suspend:async()=>{},
    credentials:{available:()=>true},engine:{available:()=>false,stop:async()=>{}},
    viewer:{available:()=>true,stop:async()=>{}},desktopHost:{close:async()=>{}}});
  await controller.action('remote_desktop_setup',{enabled:true});
  await controller.update();
  assert.equal(controller.state.console_enabled,true);
  await assert.rejects(controller.action('remote_decide',{id,accept:true,remember:true}),/remote_not_allowed/);
  assert.deepEqual(trace,[]);
  await controller.action('remote_decide',{id,accept:false,remember:false});
  assert.equal(calls.at(-1)[0],'remote_decide');
  await controller.action('remote_decide',{id,accept:true});
  await assert.rejects(controller.action('remote_end_desktop',{id:'other'}),/remote_expired/);
  await controller.action('remote_end_desktop',{id});
  assert.ok(!host.active);
  assert.equal(calls.some(([name])=>name==='remote_revoke'),false);
  state.incoming=[{...permit,engine:'rdp-v1'}];await assert.rejects(host.accept(id),/remote_expired/);
  state.incoming=[{...permit,interactive:false}];await assert.rejects(host.accept(id),/remote_expired/);
  await controller.lock(true);await assert.rejects(host.accept(id),/remote_local_required/);
  await controller.close();
});
test('approval cancelled before capture and stream delivery releases all resources',async t=>{
  const {host,options,state,trace,permissions}=fixture(t);
  permissions.desktop=true;await host.set(true);
  host.input=e=>({...options.input(e),query:async()=>{state.incoming=[];}});
  await assert.rejects(host.accept(id),/remote_expired/);
  assert.ok(!trace.includes('media'));assert.ok(trace.includes('release'));
  state.incoming=[permit];host.input=options.input;
  const original=host.core.attachDesktop;
  host.core.attachDesktop=async(...args)=>{await host.lock(true);return original(...args);};
  await assert.rejects(host.accept(id),/remote_expired/);
  assert.ok(trace.includes('disconnect'));assert.equal(host.active,null);
});
test('IPC rejects invalid requests before any connection and clamps the display envelope',async()=>{
  await assert.rejects(attachDesktop(null,null,'bad',peer),/remote_expired/);
  await assert.rejects(attachDesktop(null,null,id,'bad'),/remote_expired/);
  assert.deepEqual(viewport({width:3840,height:2160}),{width:1440,height:810});
  assert.deepEqual(viewport({width:800,height:600}),{width:800,height:600});
  assert.throws(()=>viewport({width:0,height:400}));assert.throws(()=>lengthBytes(0x400000));
  assert.deepEqual([...lengthBytes(127)],[127]);assert.deepEqual([...lengthBytes(16384)],[128,128,1]);
});
function channel(t,localPointer){
  const socket=new EventEmitter(),written=[],events=[],end=[];
  Object.assign(socket,{resume(){},write(d){written.push(d);return true;},destroy(){}});
  const session=new DesktopSession({socket,width:4,height:2,localPointer,capture:async()=>Buffer.alloc(32,77),
    apply:e=>events.push(...e),end:r=>end.push(r)});
  const feed=(...v)=>socket.emit('data',Buffer.from(v));
  const open=()=>{socket.emit('data',Buffer.from('RFB 003.'));socket.emit('data',Buffer.from('008\n'));feed(1,1);};
  t.after(()=>session.stop());
  return {session,written,events,end,feed,open};
}
test('arbitrary chunk boundaries, pre-frame input, held keys, pointer bounds and empty updates',async t=>{
  const {session,written,events,end,feed,open}=channel(t);open();
  feed(5,1,0,0,0,0);assert.deepEqual(events,[]);
  feed(2,0,0,1,255,255,254,254,3,0,0,0,0,0,0,4,0,2);
  await new Promise(ok=>setTimeout(ok,50));
  assert.equal(written.at(-1)[3],2);assert.equal(session.rendered,true);
  feed(5,5,255,255,255,255);feed(5,0,0,0,0,0);
  assert.deepEqual(events[0],{type:'move',x:65535,y:65535});
  assert.deepEqual(events.filter(e=>e.type==='button').map(e=>e.down),[true,true,false,false]);
  feed(255,0,0,1,0,0,0,0,0,0,0,157,255,0,0,0,0,0,0,0,0,0,0,157);
  assert.deepEqual(events.slice(-2).map(e=>[e.code,e.down]),[[285,true],[285,false]]);
  feed(3,1,0,0,0,0,0,4,0,2);
  await new Promise(ok=>setTimeout(ok,150));assert.deepEqual([...written.at(-1)],[0,0,0,0]);
  feed(6,0,0,0,0,0,0,1,1);assert.deepEqual(end,[]);
  feed(251);assert.deepEqual(end,['remote_engine_failed']);assert.ok(session.stopped);
});
test('malformed frames, extra channels and excessive lengths fail closed',t=>{
  for(const bytes of [[2,0,1,1],[6,0,0,0,0,1,0,1],[3,0,0,0,0,0,0,0,0,0],[150],[248]]){
    const {feed,open,end}=channel(t);open();feed(...bytes);assert.deepEqual(end,['remote_engine_failed']);
  }
});
test('console sends one local cursor per negotiation, with an opaque tip and transparent background',async t=>{
  const {session,written,feed,open}=channel(t);open();
  const requested=[];
  session.capture=async(jpeg,cursor)=>{requested.push(cursor);return Buffer.alloc(32,77);};
  await session.frame();
  assert.equal(written.at(-1)[3],1);
  feed(2,0,0,1,255,255,255,17); // encodings: Cursor (-239)
  await session.frame();
  const bytes=written.at(-1),mask=bytes.subarray(16+16*20*4);
  assert.equal(bytes[3],1,'cursor works without resending an unchanged desktop');
  assert.equal(bytes.readInt32BE(12),-239);
  assert.equal(bytes.readUInt32BE(4),0,'top-left hotspot');
  assert.equal(bytes.readUInt16BE(8),16);
  assert.equal(bytes.readUInt16BE(10),20);
  assert.equal(mask.length,40);
  assert.equal(mask[0],0x80);
  assert.equal(mask[1],0);
  await session.frame();
  assert.deepEqual([...written.at(-1)],[0,0,0,0]);
  feed(2,0,0,0);await session.frame();
  assert.deepEqual(requested,[false,true,true,false]);
});
test('local pointer requires both a cursor-free capture source and an RFB Cursor client',async t=>{
  for(const source of [false,true])for(const viewer of [false,true]){
    const {session,written,feed,open}=channel(t,source);open();
    const expected=source&&viewer;
    const pixels=Buffer.alloc(32,77);
    let local;
    session.capture=async(_jpeg,cursor)=>{local=cursor;return pixels;};
    if(viewer)feed(2,0,0,1,255,255,255,17);
    else feed(2,0,0,0);
    await session.frame();
    const bytes=written.at(-1);
    assert.equal(local,expected);
    assert.equal(session.clientCursor,expected);
    assert.equal(bytes[3],expected?2:1);
    assert.equal(bytes.readInt32BE(12),expected?-239:0);
    assert.deepEqual(bytes.subarray(-pixels.length),pixels);
    feed(5,0,0,3,0,1);
    await session.frame();
    assert.deepEqual([...written.at(-1)],[0,0,0,0]);
  }
});
test('pointer input wakes the pending idle frame, then backs off again without unsolicited captures',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const {session,written,feed,open}=channel(t);open();
  await session.frame();
  const request=()=>feed(3,1,0,0,0,0,0,4,0,2);
  const tick=async ms=>{t.mock.timers.tick(ms);await Promise.resolve();};
  for(let i=0;i<6;i++){request();await tick(session.delay);}
  assert.equal(session.delay,425);
  const count=written.length;
  request();await tick(100);assert.equal(written.length,count);
  feed(5,0,0,2,0,1);await tick(1);
  assert.equal(written.length,count+1);
  assert.equal(session.delay,85);
  await tick(600);assert.equal(written.length,count+1);
  request();await tick(1);
  assert.ok(session.delay>85);
  assert.equal(written.length,count+2);
});
