'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
const {Credentials}=require('../ui/app/rdp-credentials.cjs'),{RdpEngine,argumentsFor,windowSize}=require('../ui/app/rdp-engine.cjs'),{Remote}=require('../ui/app/remote.cjs');
const peer='a'.repeat(64),certificate='b'.repeat(64);
test('native Windows host restarts without the PowerShell Cert drive',{skip:process.platform!=='win32'},async t=>{
  const {promisify}=require('node:util'),run=promisify(require('node:child_process').execFile);
  const script=path.resolve(__dirname,'../ui/app/rdp-host.ps1').replaceAll("'","''");
  const {stdout}=await run('powershell.exe',['-NoProfile','-Command',"Remove-PSDrive Cert -Force -ErrorAction SilentlyContinue; & '"+script+"' -Mode Inspect"],{windowsHide:true,timeout:20000});
  const result=JSON.parse(stdout.trim().replace(/^\uFEFF/,''));
  if(['remote_host_unavailable','remote_firewall'].includes(result.error)){t.skip('Native RDP host is not configured on this machine');return;}
  assert.equal(result.ready,true,result.error||'Native RDP inspection did not report readiness');assert.match(result.certificate,/^[a-f0-9]{64}$/);
});
test('credential store refuses plaintext backends and persists only OS ciphertext',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'notch-remote-'));try{
    const encrypted=new Map();let i=0;const storage={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=> 'gnome_libsecret',encryptString:s=>{const b=Buffer.from('encrypted-'+i++);encrypted.set(b.toString(),s);return b;},decryptString:b=>encrypted.get(b.toString())};
    const store=new Credentials(storage,dir,'linux'),secret={username:'DOMAIN\\account',password:'not-a-real-password'};
    store.save(peer,secret);assert.deepEqual(store.read(peer),secret);assert(!fs.readFileSync(store.file(peer),'utf8').includes(secret.password));
    storage.getSelectedStorageBackend=()=> 'basic_text';assert.throws(()=>store.save(peer,secret),/key_store_unavailable/);assert.throws(()=>store.read(peer),/key_store_unavailable/);
    store.forget(peer);assert.equal(store.read(peer),null);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('RDP uses pinned loopback and stdin; only its own Flatpak instance is stopped',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'notch-engine-'));try{
    fs.mkdirSync(path.join(dir,'engines'));fs.writeFileSync(path.join(dir,'engines/freerdp.json'),JSON.stringify({kind:'flatpak',executable:process.execPath,appId:'com.freerdp.FreeRDP',env:{}}));
    let argv,stdin='',exits=[],runs=[];const child=new EventEmitter();child.exitCode=null;child.stdio=[new PassThrough(),new PassThrough(),new PassThrough(),new PassThrough()];[child.stdin,child.stdout,child.stderr]=child.stdio;child.stdin.on('data',b=>stdin+=b);child.kill=()=>{child.exitCode=0;child.emit('exit',0);};
    const engine=new RdpEngine({directory:dir,platform:'linux',display:()=>({workArea:{width:1280,height:766},scaleFactor:2}),onExit:e=>exits.push(e),spawnProcess:(exe,args)=>{argv=args;return child;},run:async(exe,args)=>{runs.push(args);return {stdout:'999999\n'};}});
    engine.start({port:48123,certificate},{username:'domain\\user',password:'secret-for-test'});child.stdio[3].write('123456\n');
    assert.equal(stdin,'secret-for-test\n');assert(!JSON.stringify(argv).includes('secret-for-test'));assert(argv.includes('/v:127.0.0.1:48123'));assert(argv.includes('/cert:fingerprint:sha256:'+certificate));assert(!argv.some(a=>a.startsWith('/p:')||a.includes('ignore')));
    assert(argv.includes('/size:2176x1302'));assert(argv.includes('+dynamic-resolution'));assert(argv.includes('+disp'));assert(argv.includes('+decorations'));assert(!argv.includes('/size:1280x720'));assert(!argv.some(a=>a.includes('smart-sizing')||a.includes('%')));
    await engine.stop();assert.deepEqual(runs[0],['kill','123456']);assert(!runs.some(a=>a.includes('999999')||a.includes('--user')));assert.deepEqual(exits,['']);
    assert.throws(()=>argumentsFor({port:0,certificate},'user'),/remote_certificate/);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('RDP window dimensions account for actual work area and DPI',()=>{
  for(const d of [{workArea:{width:1280,height:766},scaleFactor:2},{workArea:{width:1920,height:1040},scaleFactor:1},{workArea:{width:910,height:480},scaleFactor:1.5}]){
    const s=windowSize(d);assert(s.width<d.workArea.width*d.scaleFactor);assert(s.height<d.workArea.height*d.scaleFactor);assert.equal(s.width%2,0);assert.equal(s.height%2,0);
  }
});
test('Mac trial uses the pinned client, Retina points, private pipes and no Flatpak on stop',async()=>{
  const display=()=>({workArea:{width:1280,height:766},scaleFactor:2});
  const child=new EventEmitter();
  child.exitCode=null;child.signalCode=null;
  child.stdio=Array.from({length:4},()=>new PassThrough());
  [child.stdin,child.stdout,child.stderr]=child.stdio;
  let cli,options='',input='',exits=[];
  child.stdio[3].on('data',b=>options+=b);
  child.stdin.on('data',b=>input+=b);
  child.kill=signal=>{assert.equal(signal,'SIGTERM');child.signalCode=signal;child.emit('exit',null,signal);};
  const engine=new RdpEngine({platform:'darwin',trial:true,display,onExit:x=>exits.push(x),
    run:()=>assert.fail('should not run flatpak'),
    spawnProcess:(exe,args)=>{assert.equal(exe,'/trial/sdl-freerdp');cli=args;return child;}});
  engine.configuration=verify=>{assert.equal(verify,true);return {kind:'mac',executable:'/trial/sdl-freerdp'};};
  const tunnel={port:48123,certificate};
  const value={username:'qa-user',password:'local-test-only'};
  assert.throws(()=>engine.start({...tunnel,certificate:''},value),/remote_certificate/);
  assert.throws(()=>engine.start(tunnel,{...value,username:'qa\n\/cert:ignore'}),/remote_certificate/);
  engine.start(tunnel,value);
  assert.deepEqual(cli,['/args-from:fd:3']);
  assert.equal(input,value.password+'\n');
  assert(!options.includes(value.password));
  const args=options.trim().split('\n');
  for(const a of ['/v:127.0.0.1:48123','/cert:fingerprint:sha256:'+certificate+',deny','/u:qa-user','/sec:nla',
    '/size:1088x650','+dynamic-resolution','+disp','/gfx:AVC444:on','/proxy:ignore','/from-stdin:force'])assert(args.includes(a),a);
  assert(!args.some(a=>a.startsWith('/p:')||a==='/cert:ignore'));
  assert.throws(()=>engine.start(tunnel,value),/remote_busy/);
  await engine.stop();assert.deepEqual(exits,['']);assert.equal(engine.child,null);
  assert.equal(new RdpEngine({platform:'darwin',trial:false}).available(),false);
});
test('Mac prompts again after a rejected saved password without repeating the failed sign-in',async t=>{
  t.mock.method(RdpEngine.prototype,'available',()=>true);
  let reads=0,launches=0;
  const controller={peer,state:'ready',port:48123,certificate,engine:'rdp-v1'};
  const core={call:async name=>name==='remote_status'?{incoming:[],grants:[],controller}:{ok:true}};
  const remote=new Remote({platform:'darwin',trial:true,directory:'.',core,viewer:{available:()=>true},
    credentials:{available:()=>true,read:()=>{reads++;return {username:'qa',password:'test-only'};}},
    suspend:async()=>{},hold:()=>{},attention:()=>{}});
  remote.engine.start=()=>{launches++;};
  await remote.update();
  remote.engine.onExit('remote_login_failed');
  await remote.action('remote_connect',{peer,mode:'rdp'});
  await remote.update();
  assert.equal(remote.state.credential,true);
  assert.equal(reads,1);assert.equal(launches,1);
});
test('product login stays visible until submitted, secrets never reach the core, cancellation restores KVM',async()=>{
  let controller=null,calls=[],started=[],held=0,suspensions=[],saved=[];
  const core={call:async(action,fields)=>{calls.push({action,fields});if(action==='remote_status')return {host_ready:false,incoming:[],grants:[],controller};if(action==='remote_stop')controller={...controller,state:'ended'};return {ok:true};}};
  const engine={child:null,available:()=>true,start:(t,c)=>{started.push({...c});engine.child={};},stop:async()=>{engine.child=null;}};
  const remote=new Remote({core,directory:'.',storage:{},platform:'linux',engine,credentials:{available:()=>true,read:()=>null,save:(p,v)=>saved.push({...v}),forget:()=>{}},hold:v=>held+=v?1:-1,attention:()=>{},suspend:async v=>suspensions.push(v)});
  controller={peer,state:'ready',port:48123,certificate};await remote.update();await remote.update();assert(remote.state.credential);assert.equal(held,1);assert.equal(started.length,0);
  const fields={username:'account',password:'private-test-secret',remember:true};await remote.action('remote_login',fields);assert.equal(fields.password,'');assert.equal(held,0);assert.equal(started.length,1);assert.equal(saved.length,1);assert(!JSON.stringify(calls).includes('private-test-secret'));
  await remote.update();assert.equal(remote.state.controller.state,'active');await remote.action('remote_stop',{});await remote.update();assert.equal(engine.child,null);assert.deepEqual(suspensions,[true,false]);assert(!JSON.stringify(remote.state).includes('private-test-secret'));
});
test('locked credential vault offers fresh input and does not auto-open a remote window',async()=>{
  let opened=0;const remote=new Remote({core:{call:async()=>({host_ready:false,incoming:[],grants:[],controller:{peer,state:'ready',port:48123,certificate}})},directory:'.',storage:{},platform:'linux',engine:{available:()=>true,child:null,start:()=>opened++},credentials:{available:()=>false,read:()=>{throw new Error('remote_credentials_locked');}},hold:()=>{},attention:()=>{},suspend:async()=>{}});
  await remote.update();assert(remote.state.credential);assert.equal(remote.state.key_store,false);assert.equal(opened,0);assert.equal(remote.state.error,'remote_credentials_locked');
});

test('Windows launches an approved UOS desktop without an account prompt or a renderer-visible ticket',async()=>{
  const calls=[];
  const ticket='1'.repeat(64);
  const controller={peer,state:'ready',port:43811,engine:'desktop-v1',local_ticket:ticket};
  const core={call:async(action,fields)=>{
    calls.push({action,fields});
    return action==='remote_status'?{controller,host_ready:true,incoming:[],grants:[]}:true;
  }};
  const viewer={child:null,available:()=>true,start:async t=>{
    assert.equal(t.local_ticket,ticket);
    viewer.child={};
  },stop:async()=>{viewer.child=null;}};
  const remote=new Remote({core,directory:'.',platform:'win32',engine:{available:()=>false,stop:async()=>{}},
    desktopHost:{close:async()=>{}},viewer,credentials:{available:()=>true,read:()=>{throw Error('unexpected credentials');}},
    attention:()=>assert.fail('no password prompt for desktop-v1'),hold:()=>{},suspend:async()=>{}});
  await remote.action('remote_connect',{peer});
  assert.deepEqual(calls[0].fields,{peer,engines:['desktop-v1']});
  await remote.update();
  assert.equal(remote.state.controller.state,'active');
  assert(!JSON.stringify(remote.state).includes(ticket));
  assert.equal(remote.state.credential,false);
  await remote.action('remote_stop');
  assert.equal(viewer.child,null);
});

test('a declined or ended remote request cannot keep KVM suspended',async()=>{
 let incoming=[{id:'request',peer,state:'waiting'}];const suspensions=[];
 const remote=new Remote({core:{call:async()=>({host_ready:true,incoming,grants:[],controller:null})},directory:'.',storage:{},platform:'linux',engine:{available:()=>true,child:null,stop:async()=>{}},credentials:{available:()=>true},hold:()=>{},attention:()=>{},suspend:async v=>suspensions.push(v)});
 await remote.update();assert.equal(remote.suspended,true);incoming=[{id:'request',peer,state:'declined'}];await remote.update();assert.equal(remote.suspended,false);assert.deepEqual(suspensions,[true,false]);
});

test('host identity comparison holds the panel and pauses KVM until confirmation ends',async()=>{
 let pending=[{id:'binding',role:'controller'}],held=0,attention=0;const suspensions=[];
 const remote=new Remote({core:{call:async()=>({host_ready:false,incoming:[],grants:[],controller:null,host:{pending}})},directory:'.',storage:{},platform:'linux',engine:{available:()=>true,child:null,stop:async()=>{}},credentials:{available:()=>true},hold:v=>held+=v?1:-1,attention:()=>attention++,suspend:async v=>suspensions.push(v)});
 await remote.update();await remote.update();assert.equal(held,1);assert.equal(attention,1);pending=[];await remote.update();assert.equal(held,0);assert.deepEqual(suspensions,[true,false]);
});
