'use strict';
// Legacy smoke fixtures remain available; production uses the actual eIsland app.
if(!process.env.NOTCH_CANDIDATE_SMOKE&&!process.env.NOTCH_CANDIDATE_BACKGROUND_TEST&&!process.env.NOTCH_CANDIDATE_UI&&require('node:fs').existsSync(require('node:path').join(__dirname,'../eisland/out/main/index.js'))){
  require('./eisland.cjs');
}else{
const { app, BrowserWindow, ipcMain, dialog, screen, shell, Notification, Tray, Menu, nativeImage, safeStorage, globalShortcut, clipboard, ClipboardItem, powerSaveBlocker, powerMonitor, systemPreferences } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { startCore } = require('./core-client.cjs');
const { coreExecutable } = require('./core-executable.cjs');
const text = require('./candidate-messages.cjs');
const {Updates,health,updateNotification} = require('./updates.cjs');
const {GitHubUpdateSource} = require('./github-updates.cjs');
const startup=require('./startup.cjs');
const {ClipboardSync}=require('./clipboard-sync.cjs');
const {ClipboardPort}=require('./clipboard-port.cjs');
const {Kvm}=require('./kvm.cjs');
const {Island}=require('./island.cjs');
const {Receive}=require('./receive.cjs');
const {Sharing}=require('./sharing.cjs');
const {Remote}=require('./remote.cjs');
const {HostAwake}=require('./host-awake.cjs');
const {RuntimeHealth}=require('./runtime-health.cjs');
const {Widgets,SystemStatus}=require('./widget-state.cjs');
const {ModuleHost,notificationText:moduleText}=require('./module-host.cjs');
app.enableSandbox();
const publicBuild=require('./public-channel.cjs').isPublic();
app.setName(publicBuild?'NotchShare':'NotchShare Candidate');
const directory = process.env.NOTCH_CANDIDATE_DATA || path.join(app.getPath('appData'), publicBuild?'NotchShare Desktop':'notchshare-v3-candidate');
fs.mkdirSync(directory,{recursive:true,mode:0o700});
app.setPath('userData', directory);
app.setAppUserModelId(publicBuild?'NotchShare.Desktop':'NotchShare.Candidate');
const smoke = process.env.NOTCH_CANDIDATE_SMOKE === '1';
const background = process.env.NOTCH_TEST_MODE==='1'&&process.env.NOTCH_CANDIDATE_BACKGROUND_TEST==='1';
const testUpdateRequest=background?process.env.NOTCH_CANDIDATE_TEST_UPDATE_REQUEST:'';
delete process.env.NOTCH_CANDIDATE_TEST_UPDATE_REQUEST;
let win, core, tray, timer, updates, quitting = false, expanded = false, errors = '', lastState;
let startupError='';
let panelPage='home',inputHeld=false;
const widgets=new Widgets(directory,()=>notify(text.timerTitle,text.timerComplete,'local-timer'));
const localSystem=new SystemStatus();
const panelPages=new Set(['home','files','devices','server','settings']);
let clip;
let kvm, island, receive,sharing,remote,awake,runtimeHealth,moduleHost;
const selections = new Map(), notices = new Map();
function valid(event) { return win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame; }
function bounds(){island?.apply();}
function inputFocus(value){if(inputHeld===value)return;inputHeld=value;island?.hold(value);}
function setExpanded(value,activate=false){island?.set(value,activate);if(!value){inputFocus(false);if(!island?.motion.active){panelPage='home';island?.page('home');}}if(!smoke&&!background){if(activate)win.show();else win.showInactive();}}
function notify(title, body, id, onClick = () => setExpanded(true, true)) { if (smoke || background || !Notification.isSupported()) return; const n = new Notification({ title, body, silent: true }); n.on('click', onClick); n.show(); notices.set(id,n); }
async function poll() {
  if(background&&process.env.NOTCH_CANDIDATE_TEST_STOP&&fs.existsSync(process.env.NOTCH_CANDIDATE_TEST_STOP)){quitting=true;app.quit();return;}
  try {
    const status = await core.call('status');
    await remote?.update();
    awake?.update((remote?.state.rdp_ready??remote?.state.host_ready)===true);
    if(sharing)sharing.update(status).catch(()=>{errors='operation_failed';});
    let login;try{login={...startup.get(app,process.env.NOTCH_INSTALL_ROOT||''),error:startupError};}catch{login={available:false,enabled:false,error:'startup_conflict'};}
    lastState = { ...status, page:panelPage,motion:island?.motion,widgets:widgets.read(),system:localSystem.sample(),modules:moduleHost?.state,power:awake?.state,remote:remote?.state, sharing:sharing?.state,kvm:kvm?.state,clipboard:clip?.state,startup:login,updates:updates?.state, persistent: core.persistent, error: status.error||receive?.error||'', expanded };
    runtimeHealth?.update(lastState);
    await receive?.opened(status.transfers);
    for (const t of status.transfers) {
      const phase = `${t.id}:${t.state}`;
      if (notices.has(phase)) continue;
      notices.set(phase, null);
      if (t.direction === 'receive' && t.state === 'offered') notify(text.receiveTitle, `${t.names.slice(0,3).join('、')} · ${text.receiveSuffix}`, phase);
      if (t.direction === 'receive' && t.state === 'completed') notify(text.completeTitle, `${t.names.length} ${text.completeSuffix}`, phase);
    }
    win.webContents.send('candidate:update', lastState);
  } catch { errors = 'core_unavailable';runtimeHealth?.update({...lastState,error:errors}); win.webContents.send('candidate:update', { ...lastState, error: errors, expanded }); }
}
function stage(paths) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 64) throw new Error('too_many_files');
  const files = paths.map(file => { if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('invalid_selection');
    const stat = fs.lstatSync(file); if ((!stat.isFile()&&!stat.isDirectory()) || stat.isSymbolicLink()) throw new Error('files_only');
    return { path: file, name: path.basename(file), size:stat.isDirectory()?0:stat.size,folder:stat.isDirectory() }; });
  const id = crypto.randomUUID(); selections.set(id, { files, expires: Date.now()+3600000 });
  while (selections.size > 20) selections.delete(selections.keys().next().value);
  return { id, files: files.map(({name,size,folder}) => ({name,size,folder})) };
}
function handler(channel, fn) { ipcMain.handle(channel, async (event,...args) => {
  if (!valid(event)) return {ok:false,error:'ipc_not_authorized'};
  try { return {ok:true,result:await fn(...args)}; } catch(e) { return {ok:false,error: /^[a-z_]+$/.test(e.message) ? e.message : 'operation_failed'}; }
}); }
app.whenReady().then(async () => {
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }
  const loopback = smoke || background || process.env.NOTCH_TEST_MODE==='1';
  const executable = app.isPackaged ? path.join(process.resourcesPath,'notchd'+(process.platform==='win32'?'.exe':'')) : coreExecutable(path.resolve(__dirname,'../..'),{loopback});
  const storage=smoke||background ? {isEncryptionAvailable:()=>false,getSelectedStorageBackend:()=> 'basic_text'} : safeStorage;
  core = await startCore({ directory, executable, name: os.hostname(), safeStorage:storage, loopback });
  updates=new Updates(process.env.NOTCH_INSTALL_ROOT||'',core,{
    github:smoke||background?undefined:new GitHubUpdateSource(directory,storage),
    onStaged:version=>{const message=updateNotification(app.getLocale(),version);notify(message.title,message.body,'software-update',()=>{panelPage='settings';island?.page(panelPage);setExpanded(true,true);});},
  });
  clip=new ClipboardSync({core,clipboard:new ClipboardPort({clipboard,ClipboardItem,nativeImage}),nativeImage});
  const persistent=!smoke&&!background;
  const {MacPermissions}=require('./mac-permissions.cjs');
  const permissions=process.platform==='darwin'&&persistent?new MacPermissions({systemPreferences,shell}):null;
  if(permissions)await permissions.refresh();
  kvm=new Kvm({core,scale:()=>process.platform==='darwin'?1:screen.getPrimaryDisplay().scaleFactor});
  if(persistent)sharing=new Sharing({core,kvm,clip,permissions,file:path.join(directory,'sharing-settings.json')});
  else await kvm.listen();
  if(!smoke&&!background){try{startup.menu(app,shell,process.env.NOTCH_INSTALL_ROOT||'');}catch{startupError='startup_shortcut_failed';}}
  win = new BrowserWindow({ width:210, height:40, frame:false, transparent:true, alwaysOnTop:true, skipTaskbar:true, show:false,
    resizable:false, webPreferences:{preload:path.join(__dirname,'candidate-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false} });
  island=new Island({window:win,screen,file:path.join(directory,'island-placement.json'),passive:smoke||background,animated:!smoke&&!background,reducedMotion:()=>systemPreferences.getAnimationSettings().prefersReducedMotion,changed:value=>{expanded=value;if(!value){inputFocus(false);if(!island?.motion.active){panelPage='home';island?.page('home');}}const next={...lastState,page:panelPage,motion:island?.motion,expanded};if(lastState)lastState=next;win.webContents.send('candidate:update',next);}});
  moduleHost=new ModuleHost({core,expand:setExpanded,hold:value=>island.hold(value),canCollapse:()=>island.holds===0&&!island.dragging&&!island.inside,
    changed:modules=>{if(lastState&&!win.isDestroyed()){lastState={...lastState,modules,page:panelPage,motion:island?.motion,expanded};win.webContents.send('candidate:update',lastState);}},
    notify:({count},open)=>{if(smoke||background)return;if(!Notification.isSupported())throw new Error('module_notification_failed');const notice=new Notification({title:moduleText.title,body:moduleText.body(count),silent:false});notice.on('click',open);notice.show();}
  });
  receive=new Receive({core,dialog,shell,window:()=>win,hold:value=>island.hold(value),defaultPath:app.getPath('downloads')});const initialStatus=await core.call('status');receive.seed(initialStatus.transfers);lastState={...initialStatus,page:panelPage,motion:island.motion,persistent:core.persistent,expanded};
  remote=new Remote({core,directory,storage,permissions,display:()=>screen.getPrimaryDisplay(),attention:()=>setExpanded(true,true),hold:value=>island.hold(value),suspend:async value=>{if(sharing)sharing.remoteSuspended=value;if(value)await kvm.pause();}});
  await remote.initialize();
  const lockReasons=new Set();
  for(const name of ['lock-screen','suspend','unlock-screen','resume']){
    powerMonitor.on(name,()=>{
      if(name==='lock-screen'||name==='suspend')lockReasons.add(name);
      else lockReasons.delete(name==='resume'?'suspend':'lock-screen');
      void remote.lock(lockReasons.size>0).catch(()=>{});
    });
  }
  if(!smoke&&!background)awake=new HostAwake({powerSaveBlocker,powerMonitor});
  if(!smoke&&!background)runtimeHealth=new RuntimeHealth(directory,Number(process.env.NOTCH_RELEASE_VERSION||1));
  win.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('render-process-gone', () => { errors='renderer_failed'; });
  handler('candidate:action', async(action, fields={}) => {
    if(!fields||typeof fields!=='object'||Array.isArray(fields)||JSON.stringify(fields).length>16384)throw new Error('invalid_request');
    if(['module_list','module_view','module_action','module_config'].includes(action))return moduleHost.action(action,fields);
    if(action==='widgets_get')return widgets.read();
    if(action==='widgets_save')return widgets.save(fields);
    if(action==='remote_status')return remote.state;
    if(action==='host_status')return core.call('host_status');
    if(['host_install','host_disable','host_bind','host_bind_confirm','host_bind_reject','remote_setup','remote_desktop_setup','remote_end_desktop','remote_connect','remote_login','remote_stop','remote_decide','remote_revoke','remote_forget'].includes(action))return remote.action(action,fields);
    if(action==='diagnostic'){let native;try{native=await kvm.diagnostic();}catch{native={error:'kvm_native_failed'};}return {...await core.call('diagnostic'),modules:moduleHost.diagnostic(),kvm:native,health:runtimeHealth?.diagnostic()};}
    if(action==='decide'&&fields?.accept===true)return receive.accept(fields?.id);
    if(action==='open_received')return receive.open(fields?.id);
    if(action==='sharing_peer'&&sharing)return sharing.select(fields.peer);
   if(action==='sharing_arrange'&&sharing)return sharing.arrange(fields);
   if(action==='sharing_permissions'&&permissions){
     if(fields.pane)return permissions.open(fields.pane);
     const state=await permissions.refresh();
     await remote.refreshPermissions();
     if(sharing)sharing.lastAttempt=0;
     return state;
   }
    if(action==='kvm_config')return sharing?sharing.set('keyboard',fields?.enabled,fields?.peer):kvm.sharing(fields?.enabled,fields?.peer,fields?.side);
    if(action==='kvm_layout')return sharing?sharing.layout(fields?.side):kvm.layout(fields?.side,fields);
    if(action==='kvm_start')return kvm.start();
    if(action==='kvm_leave')return kvm.leave();
    if(action==='clipboard_config')return sharing?sharing.set('clipboard',fields?.enabled,fields?.peer):clip.configure(fields?.enabled,fields?.peer);
    if(action==='startup_set')return startup.set(app,process.env.NOTCH_INSTALL_ROOT||'',fields?.enabled);
    if(action==='update_check')return updates.check();
    if(action==='update_github_token')return updates.setGitHubToken(fields.token);
    if(action==='update_apply'){if(kvm.state.active||remote?.suspended||remote?.setting)throw new Error('update_busy');await updates.ensureIdle();sharing?.close();try{await kvm.pause();await clip.pause();await updates.apply();}catch(e){if(sharing)sharing.closed=false;throw e;}quitting=true;setTimeout(()=>app.quit(),200);return true;}
    if(action==='revoke')await kvm.pause();
    if(action==='revoke'&&clip.state.enabled)await clip.pause();
    if (!['status','invite','join','pair_nearby','confirm_pair','decide','cancel','pause','revoke','diagnostic'].includes(action)) throw new Error('unknown_action');
    if (!fields || typeof fields !== 'object' || JSON.stringify(fields).length > 16384) throw new Error('invalid_request');
    const result=await core.call(action,fields);
    if(action==='revoke')sharing?.forget(fields.peer);
    return result;
  });
  handler('candidate:select', async() => { const result = await dialog.showOpenDialog(win,{properties:['openFile','multiSelections'],title:text.selectTitle}); return result.canceled ? null : stage(result.filePaths); });
  handler('candidate:select-folders', async() => { const result=await dialog.showOpenDialog(win,{properties:['openDirectory','multiSelections'],title:text.selectFolder});return result.canceled?null:stage(result.filePaths);});
  handler('candidate:stage', async paths => stage(paths));
  handler('candidate:send', async({peer,selection}) => {const saved=selections.get(selection);if (!saved || saved.expires < Date.now()) throw new Error('selection_expired');return core.call('send',{peer,paths:saved.files.map(f=>f.path)});});
  handler('candidate:open-inbox', async() => {const status=await core.call('status');const result=await shell.openPath(status.inbox);if(result)throw new Error('open_folder_failed');return true;});
  handler('candidate:toggle', async value => {if(value!==true){moduleHost.focus(false);moduleHost.dismiss();}setExpanded(value===true,value===true);return true;});
  handler('candidate:module-focus',async value=>{moduleHost.focus(value===true);return true;});
  handler('candidate:page',async value=>{if(!panelPages.has(value)||!island.page(value))throw new Error('invalid_request');panelPage=value;if(lastState){lastState={...lastState,page:panelPage};win.webContents.send('candidate:update',lastState);}return true;});
  handler('candidate:input-focus',async value=>{inputFocus(value===true);return true;});
  handler('candidate:drag',async start=>{island.drag(start===true);return true;});
  handler('candidate:quit', async() => {quitting=true;app.quit();return true;});
  const output = process.env.NOTCH_CANDIDATE_UI || path.resolve(__dirname,'../../out/candidate/index.html');
  await win.loadFile(output);bounds();if (!smoke&&!background) win.showInactive();
  win.on('blur',()=>{inputFocus(false);moduleHost.focus(false);});
  moduleHost.start();
  await poll();timer=setInterval(poll,1000);
  if(!smoke){health(process.env.NOTCH_INSTALL_ROOT||'',core,win).catch(()=>{errors='update_health_failed';updates.state={...updates.state,state:'failed',error:errors};});if(!background)updates.start();}
  win.on('close',event=>{if(!quitting){event.preventDefault();win.hide();}});
  if (!smoke&&!background) {
    const bitmap=Buffer.alloc(16*16*4);for(let y=5;y<11;y++)for(let x=2;x<14;x++){const i=(y*16+x)*4;bitmap[i]=220;bitmap[i+1]=160;bitmap[i+2]=80;bitmap[i+3]=255;}
    const icon=nativeImage.createFromBitmap(bitmap,{width:16,height:16});
    tray=new Tray(icon);tray.setToolTip(text.tray);tray.setContextMenu(Menu.buildFromTemplate([{label:text.open,click:()=>setExpanded(true,true)},{label:text.inbox,click:async()=>{const s=await core.call('status');await shell.openPath(s.inbox);}},{type:'separator'},{label:text.quit,click:()=>{quitting=true;app.quit();}}]));
    tray.on('click',()=>setExpanded(!expanded,true));
    globalShortcut.register('CommandOrControl+Alt+Shift+N',()=>setExpanded(true,true));
    try{moduleHost.shortcut(globalShortcut.register('Control+Alt+C',()=>moduleHost.activate()));}catch{moduleHost.shortcut(false);}
  }
  app.on('second-instance',()=>setExpanded(true,true));
  if(background){
    const report=process.env.NOTCH_CANDIDATE_TEST_REPORT;
    if(report){island.set(true,true);bounds();await poll();await new Promise(resolve=>setTimeout(resolve,300));fs.writeFileSync(path.join(path.dirname(report),'gui-'+String(process.env.NOTCH_RELEASE_VERSION||1)+'.png'),(await win.webContents.capturePage()).toPNG());fs.writeFileSync(report,JSON.stringify({version:Number(process.env.NOTCH_RELEASE_VERSION||1),core:true,renderer:true,hidden:!win.isVisible(),pid:process.pid}),{mode:0o600});}
    setTimeout(()=>{quitting=true;app.quit();},30000);
    if(testUpdateRequest){updates.staged=JSON.parse(fs.readFileSync(testUpdateRequest,'utf8'));await updates.apply();quitting=true;setTimeout(()=>app.quit(),200);}
  }
  if (smoke) {
    island.set(true,true);bounds();await poll();await new Promise(r=>setTimeout(r,900));
    const outputDir=process.env.NOTCH_CANDIDATE_SMOKE_OUTPUT;
    if(outputDir){fs.mkdirSync(outputDir,{recursive:true});fs.writeFileSync(path.join(outputDir,'candidate.png'),(await win.webContents.capturePage()).toPNG());
      await win.webContents.executeJavaScript('document.querySelector("[data-feature=kvm]")?.scrollIntoView({block:"start"})');await new Promise(r=>setTimeout(r,100));fs.writeFileSync(path.join(outputDir,'candidate-kvm.png'),(await win.webContents.capturePage()).toPNG());
      const isolated=await win.webContents.executeJavaScript('({node:typeof require!=="undefined"||typeof process!=="undefined",body:document.body.innerText})');
      fs.writeFileSync(path.join(outputDir,'candidate-ui.json'),JSON.stringify({node_access:isolated.node,has_files:isolated.body.includes('发送文件'),has_pairing:isolated.body.includes('添加设备'),persistent_identity:core.persistent,errors}));}
    quitting=true;app.quit();
  }
}).catch(error => { const code=/^[a-z_]+$/.test(error.message)?error.message:'startup_failed';fs.mkdirSync(directory,{recursive:true});fs.writeFileSync(path.join(directory,'startup-error.log'),`${new Date().toISOString()} ${code}\n`,{mode:0o600});if(!smoke&&!background)dialog.showErrorBox(text.startupTitle,text[code]||text.startupFailed);if(core)core.child.kill();app.exit(1); });
let closingRemote=false;
app.on('before-quit',event=>{if(remote&&!closingRemote){event.preventDefault();closingRemote=true;remote.close().finally(()=>app.quit());return;}quitting=true;moduleHost?.close();awake?.close();sharing?.close();island?.close();kvm?.close();clip?.close();clearInterval(timer);updates?.stop();globalShortcut.unregisterAll();if(core)core.child.kill();});
app.on('window-all-closed',()=>{if(quitting)app.quit();});
}
