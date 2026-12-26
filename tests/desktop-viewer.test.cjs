'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {randomBytes,createHash}=require('node:crypto'),{once,EventEmitter}=require('node:events');
const {spawnSync}=require('node:child_process'),{WebSocket}=require('ws');
const {DesktopViewer}=require('../ui/app/desktop-viewer.cjs');
const {makeBridge}=require('../ui/app/desktop-viewer/bridge.cjs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const dir=path.resolve(__dirname,'../ui/app/desktop-viewer');
test('the shipped browser bundle includes corresponding official source and notices',()=>{
  const source=fs.readFileSync(path.join(dir,'vendor/novnc-1.7.0.tgz'));
  assert.equal(createHash('sha512').update(source).digest('base64'),'ucEJOx4T2avIRCleodk7YobZj5O2Ga2AeLfQ69A/yjG9HHba2+PDgwSkN3FttrmG+70ZGx21sElNFouK13RzyA==');
  for(const name of ['AUTHORS','LICENSE.txt','LICENSE.MPL-2.0','pako-LICENSE','LICENSE.BSD-2-Clause','LICENSE.BSD-3-Clause'])
    assert.ok(fs.statSync(path.join(dir,'vendor',name)).size>0);
  assert.match(fs.readFileSync(path.join(dir,'viewer.js'),'utf8'),/noVNC 1\.7\.0/);
});
test('private bridge serves only viewer assets, requires origin AND capability, accepts just one client', {timeout:12000}, async t=>{
  let connections=0;const ticket=randomBytes(32);const upstream=net.createServer(s=>{
    connections++;let received=Buffer.alloc(0);
    function auth(chunk){received=Buffer.concat([received,chunk]);if(received.length<32)return;
      assert.deepEqual(received.subarray(0,32),ticket);s.off('data',auth);
      if(received.length>32)s.write(received.subarray(32));s.pipe(s);}
    s.on('data',auth);
  });
  upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
  const bridge=makeBridge(upstream.address().port,Buffer.from(ticket),()=>void bridge.close());
  t.after(async()=>{await bridge.close();await new Promise(r=>upstream.close(r));});
  const u=new URL(await bridge.bootstrap()),origin=u.origin,proof='session.'+u.hash.slice(1);
  assert.equal(u.hostname,'127.0.0.1');assert.equal(u.search,'');assert.ok(!u.href.includes(ticket.toString('hex')));
  const html=await fetch(origin),csp=html.headers.get('content-security-policy');
  assert.match(csp,/default-src 'none'/);assert.ok(!/unsafe-inline|unsafe-eval|\*/.test(csp));
  assert.ok(!(await html.text()).includes(proof.slice(8)));assert.equal(html.headers.get('referrer-policy'),'no-referrer');
  assert.equal((await fetch(origin+'/vendor/novnc-1.7.0.tgz')).status,404);
  const connect=(o,k,p='/stream')=>new WebSocket(origin.replace('http:','ws:')+p,['binary',k],{origin:o});
  async function denied(o,k,p){const ws=connect(o,k,p);await assert.rejects(once(ws,'open'));}
  await denied('null',proof);await denied(origin,'session.'+'0'.repeat(64));await denied(origin,proof,'/');
  assert.equal(connections,0);
  const ws=connect(origin,proof);await once(ws,'open');assert.equal(ws.protocol,'binary');
  await denied(origin,proof);const data=randomBytes(32000),reply=once(ws,'message');ws.send(data);
  const [echo,binary]=await reply;assert.ok(binary);assert.deepEqual(echo,data);assert.equal(connections,1);
  const end=once(ws,'close');await bridge.close();await end;
  await assert.rejects(fetch(origin));
});
function mock(){
  const windows=[],sessions=[];class Win extends EventEmitter{
    constructor(options){super();this.options=options;windows.push(this);this.webContents=new EventEmitter();
      this.webContents.setWindowOpenHandler=cb=>this.popup=cb;}
    setMenu(){} loadURL(){return Promise.resolve();} show(){this.shown=true;}
    isDestroyed(){return !!this.dead;} destroy(){if(!this.dead){this.dead=true;this.emit('closed');}}
  }
  const session={fromPartition(id){sessions.push(id);return Object.assign(new EventEmitter(),{setPermissionCheckHandler(){},
    setPermissionRequestHandler(){},setProxy(){return Promise.resolve();},webRequest:{onBeforeRequest(){}}});}};
  return {electron:{BrowserWindow:Win,session},sessions,windows};
}
test('window is sandboxed, invalid tunnels cannot launch, stop and late events notify once',async()=>{
  const {electron,sessions,windows}=mock(),exits=[];
  const viewer=new DesktopViewer({electron,onExit:r=>exits.push(r)});
  assert.ok(viewer.available());
  for(const tunnel of [null,{engine:'rdp-v1',port:1},...['3',0,65536,2.5].map(port=>({engine:'desktop-v1',port}))]){
    await assert.rejects(viewer.start(tunnel));assert.equal(viewer.child,null);
  }
  for(const local_ticket of [undefined,null,37,'','AA'.repeat(32),'a'.repeat(63),'a'.repeat(65),'a'.repeat(64)+'\n']){
    await assert.rejects(viewer.start({engine:'desktop-v1',port:9,local_ticket}));assert.equal(viewer.child,null);
  }
  assert.equal(windows.length,0);const tunnel={engine:'desktop-v1',port:9,local_ticket:randomBytes(32).toString('hex')};
  await viewer.start(tunnel);const w=viewer.child;
  assert.equal(w,windows[0]);assert.ok(w.shown);assert.ok(!sessions[0].startsWith('persist:'));
  assert.equal(w.options.webPreferences.sandbox,true);assert.equal(w.options.webPreferences.nodeIntegration,false);
  assert.equal(w.options.webPreferences.contextIsolation,true);assert.deepEqual(w.popup(),{action:'deny'});
  let blocked=false;w.webContents.emit('will-navigate',{preventDefault(){blocked=true;}});assert.ok(blocked);
  await assert.rejects(viewer.start(tunnel),/remote_busy/);
  w.destroy();await Promise.all([viewer.stop(),viewer.stop()]);w.webContents.emit('render-process-gone');
  assert.deepEqual(exits,['']);assert.equal(viewer.child,null);
  const pending=viewer.start(tunnel),rejected=assert.rejects(pending);await viewer.stop();await rejected;
  await viewer.start(tunnel);viewer.child.webContents.emit('render-process-gone');await viewer.stop();
  assert.deepEqual(exits,['','','remote_engine_failed']);
});
test('hidden Electron renders raw and JPEG RFB, maps Retina pointer input, blocks drops and closes once',
  {skip:process.platform==='linux'&&!process.env.DISPLAY&&!process.env.WAYLAND_DISPLAY,timeout:35000},()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'notch-viewer-test-'));
  try{
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:path|windir|systemroot|systemdrive|temp|tmp|lang|display|xdg_runtime_dir|wayland_display)$/i.test(k)));
    Object.assign(env,{HOME:profile,USERPROFILE:profile,APPDATA:profile,LOCALAPPDATA:profile,XDG_CONFIG_HOME:profile});
    const r=spawnSync(process.env.NOTCH_TEST_ELECTRON||require('electron'),['--user-data-dir='+profile,'--disable-background-networking',
      path.join(__dirname,'desktop-viewer-electron.cjs')],{env,cwd:__dirname,encoding:'utf8',timeout:28000,windowsHide:true});
    assert.equal(r.status,0,(r.stdout||'').match(/VIEWER_FAIL [^\r\n]+/)?.[0]||'isolated Electron fixture failed');
    assert.match(r.stdout,/VIEWER_PASS/);
  }finally{fs.rmSync(profile,{recursive:true,force:true,maxRetries:3,retryDelay:150});}
});
