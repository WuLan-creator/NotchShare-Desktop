'use strict';
// Run with Node: it owns the hidden Electron child and deletes its profile only
// after that child exits. No production main, Core, global shortcut or network.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const PAGES=Object.freeze(['home','files','devices','server','settings']);
const VIEWS=Object.freeze({files:['send','incoming','history'],devices:['list','sharing','remote','pairing'],server:['status','requests','connect'],settings:['general','updates','modules','widgets','about']});
const HEIGHTS=Object.freeze({home:244,files:380,devices:380,server:420,settings:380});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// This function runs in the sandboxed production renderer. It returns geometry
// and semantic identifiers only; input values never enter the layout report.
function measureLayout(){
  const panels=[...document.querySelectorAll('[role="tabpanel"]')],panel=panels[0];
  const nav=document.querySelector('[role="tablist"][aria-label="功能页面"]');
  const tabs=[...(nav?.querySelectorAll('[role="tab"]')||[])];
  const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
  const visible=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden'&&!e.closest('[hidden],[inert]');};
  const overflowing=[...document.querySelectorAll('main,.body,[role="tabpanel"],main *')].filter(e=>visible(e)&&e.clientHeight>0&&e.scrollHeight>e.clientHeight+1&&/^(auto|scroll)$/.test(getComputedStyle(e).overflowY));
  const body=document.querySelector('.body');
  // .body is also a valid page scrollport when it contains the sole mounted
  // panel and leaves the fixed tablist outside of that scrolling region.
  const scrollport=body?.contains(panel)&&!body.contains(nav)?body:panel;
  const leaks=overflowing.filter(e=>!panel?.contains(e)&&e!==scrollport);
  const outer=[document.documentElement,document.body,document.getElementById('root'),document.querySelector('main')].filter(Boolean);
  const style=getComputedStyle(document.querySelector('main'));
  const features=[...document.querySelectorAll('[data-feature]')].filter(visible).map(e=>e.dataset.feature);
  return {
    page:panel?.dataset.page,panels:panels.map(e=>({id:e.id,page:e.dataset.page,tag:e.tagName,labelledby:e.getAttribute('aria-labelledby')})),
    tabs:tabs.map(e=>({id:e.id,page:e.dataset.page,controls:e.getAttribute('aria-controls'),selected:e.getAttribute('aria-selected'),tabindex:e.tabIndex,bounds:rect(e)})),
    viewport:{width:innerWidth,height:innerHeight},panel_bounds:panel?rect(panel):null,scrollport_bounds:scrollport?rect(scrollport):null,nav_bounds:nav?rect(nav):null,
    horizontal_overflow:outer.some(e=>e.scrollWidth>e.clientWidth+1)||(!!panel&&panel.scrollWidth>panel.clientWidth+1),
    outer_scroll:outer.some(e=>e.scrollTop!==0||e.scrollLeft!==0||e.scrollHeight>e.clientHeight+1)||(!!body&&body!==scrollport&&(body.scrollTop!==0||body.scrollHeight>body.clientHeight+1)),
    scroll_leaks:leaks.map(e=>e.id||e.className||e.tagName),scrollable:overflowing.map(e=>e.id||e.className||e.tagName),
    scroll_metrics:overflowing.map(e=>({id:e.id,class:e.className,client_height:e.clientHeight,scroll_height:e.scrollHeight})),
    document_scroll:document.scrollingElement.scrollTop,features,
    radii:['borderTopLeftRadius','borderTopRightRadius','borderBottomLeftRadius','borderBottomRightRadius'].map(key=>parseFloat(style[key])),
    sandboxed:typeof require==='undefined'&&typeof process==='undefined',
  };
}

function assertLayout(m,page){
  assert(m.sandboxed,'production renderer must stay sandboxed');
  assert.deepEqual(m.panels,[{id:'panel-'+page,page,tag:'SECTION',labelledby:'tab-'+page}],'only the current page panel may be mounted');
  assert.equal(m.page,page);assert.equal(m.tabs.length,5);
  assert.deepEqual(m.tabs.map(t=>t.page),PAGES);
  assert.deepEqual(m.tabs.filter(t=>t.selected==='true').map(t=>t.page),[page]);
  assert.deepEqual(m.tabs.filter(t=>t.tabindex===0).map(t=>t.page),[page],'tabs use a single keyboard stop');
  for(const tab of m.tabs){
    assert.equal(tab.id,'tab-'+tab.page);assert.equal(tab.controls,'panel-'+tab.page);
    assert(tab.bounds.width>0&&tab.bounds.height>0&&tab.bounds.x>=-1&&tab.bounds.y>=39&&tab.bounds.x+tab.bounds.width<=m.viewport.width+1&&tab.bounds.y+tab.bounds.height<=m.viewport.height+1,'fixed navigation must fit');
  }
  assert(!m.horizontal_overflow,'page must not overflow horizontally');
  assert(!m.outer_scroll&&m.document_scroll===0,'only the current page interior may scroll');
  assert.deepEqual(m.scroll_leaks,[],'scrollable content must belong to the current panel');
  assert(m.scrollport_bounds&&m.nav_bounds&&m.scrollport_bounds.y+m.scrollport_bounds.height<=m.nav_bounds.y+1,'page must not overlap navigation');
  if(page==='home')assert.deepEqual(m.scrollable,[],'Home must not need scrolling');
  const owners={kvm:'devices',clipboard:'devices',remote:'devices','server-ops':'server',modules:'settings'};
  for(const feature of m.features)if(owners[feature])assert.equal(owners[feature],page,'another page feature is visible: '+feature);
  const radius=Math.max(18,Math.min(26,26*m.viewport.width/440,26*m.viewport.height/244));
  assert(m.radii.every(r=>Number.isFinite(r)&&Math.abs(r-radius)<.03),'corners must use the 440 x 244 baseline');
}

function runNative(){
  if(!process.argv[2])throw Error('usage: node tools/candidate/pages_gui_test.cjs <project-evidence-directory>');
  const out=path.resolve(process.argv[2]);fs.mkdirSync(out,{recursive:true});
  const profile=fs.mkdtempSync(path.join(out,'.pages-profile-'));
  const env={...process.env,NOTCH_TEST_MODE:'1'};delete env.ELECTRON_RUN_AS_NODE;
  if(process.platform==='linux'){
    env.DISPLAY||=':0';env.XAUTHORITY||=path.join(require('node:os').homedir(),'.Xauthority');
    env.XDG_RUNTIME_DIR||='/run/user/'+process.getuid();env.DBUS_SESSION_BUS_ADDRESS||='unix:path='+env.XDG_RUNTIME_DIR+'/bus';
  }
  const resultFile=path.join(out,'result.json');
  let report={passed:false,fixture_data:true,production_app_started:false},status=1;
  fs.writeFileSync(path.join(out,'checkpoint.json'),JSON.stringify({phase:'launcher_spawn',elapsed_ms:0}));
  try{
    const child=require('node:child_process').spawnSync(require('electron'),[__filename,out,profile],{cwd:path.resolve(__dirname,'../..'),env,encoding:'utf8',windowsHide:true,timeout:60000});
    // Require this invocation's stdout, so an older result.json cannot become a pass.
    const lines=(child.stdout||'').trim().split('\n');
    report=JSON.parse(lines.at(-1)||'{}');
    if(child.error||child.status!==0||report.passed!==true){report={...report,passed:false,error:child.error?'native_child_'+child.error.code:report.error||'native_child_failed'};}
    status=report.passed?0:1;
  }catch(e){report={...report,passed:false,error:e.message};}
  finally{
    const owned=path.resolve(profile),root=path.resolve(out)+path.sep;
    assert(owned.startsWith(root)&&path.basename(owned).startsWith('.pages-profile-'));
    try{fs.rmSync(owned,{recursive:true,force:true,maxRetries:5,retryDelay:100});report.profile_cleaned=true;}
    catch{report.profile_cleaned=false;report.profile_cleanup_failed=owned;report.passed=false;status=1;}
    try{report.last_checkpoint=JSON.parse(fs.readFileSync(path.join(out,'checkpoint.json'),'utf8')).phase;}catch{}
    fs.writeFileSync(resultFile,JSON.stringify(report,null,2));
  }
  console.log(JSON.stringify(report));process.exitCode=status;
}

async function mainNative(){
  const {app,BrowserWindow,ipcMain,screen}=require('electron');
  const {Island}=require('../../ui/app/island.cjs'),{ModuleHost}=require('../../ui/app/module-host.cjs');
  const out=path.resolve(process.argv[2]),profile=path.resolve(process.argv[3]);
  app.enableSandbox();app.setPath('userData',profile);
  const started=Date.now(),stages=[];let phase='native_setup';
  function checkpoint(name){phase=name;stages.push({phase,elapsed_ms:Date.now()-started});fs.writeFileSync(path.join(out,'checkpoint.json'),JSON.stringify({phase,elapsed_ms:Date.now()-started,stages},null,2));}
  checkpoint('native_setup');
  let win,island,host,raw;
  const checks=[],captures=[],pageCalls=[],actions=[],rendererErrors=[],layoutFailures=[];
  const base={name:'隔离分页测试 · TEST ONLY',id:'fixture-pages-device',persistent:true,error:'',peers:[{id:'fixture-peer',name:'隔离测试设备 · 非真实连接',online:true,path:'direct',rtt_ms:1}],transfers:[{id:'fixture-completed',peer:'fixture-peer',direction:'receive',names:['TEST-ONLY-已完成.txt'],total:8,done:8,state:'completed',error:'',updated:1,destination:path.join(profile,'fixture-inbox')}],pairs:[],sharing:{keyboard:true,clipboard:true,side:'right',reason:''},kvm:{enabled:true,active:true,role:'duplex',direction:'receive',side:'right',peer:'fixture-peer',error:''},clipboard:{enabled:true,peer:'fixture-peer',sent:0,received:0,ignored:0,error:''},updates:{state:'staged',version:24,available_version:25,error:''},startup:{available:true,enabled:false},remote:{platform:process.platform,engine_ready:process.platform==='linux',host_ready:process.platform==='win32',incoming:[],grants:[],controller:null,credential:false,key_store:false,error:'',host:{service:{installed:false,ready:false},pending:[]}}};
  const snapshot=()=>({...base,expanded:island?.expanded===true,page:island?.currentPage||'home',modules:host?.state});
  const changed=()=>{if(win&&!win.isDestroyed())win.webContents.send('candidate:update',snapshot());};
  async function bounded(promise,label,timeout=4000){
    let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('step_timeout_'+label+'_'+phase)),timeout);})]);}finally{clearTimeout(timer);}
  }
  const exec=code=>bounded(win.webContents.executeJavaScript(code),'renderer_js');
  // A hidden compositor can throttle animation frames to one per second.
  // Allow React's tasks to run, then synchronously flush style/layout instead.
  async function settle(){await sleep(35);await exec(`(()=>{for(const a of document.getAnimations())a.finish();document.documentElement.getBoundingClientRect();})()`);}
  async function waitFor(code,label){for(let i=0;i<60;i++){if(await exec(code)){await settle();return;}await sleep(25);}throw Error('timed_out_'+label);}
  async function page(name){await exec(`document.querySelector('#tab-${name}').click()`);await waitFor(`!!document.querySelector('#panel-${name}')`,'page_'+name);}
  async function view(name){await exec(`document.querySelector('[role=tabpanel] button[data-view="${name}"]').click()`);await settle();}
  async function measure(name){
    const m=await exec('('+measureLayout.toString()+')()');
    // Collect layout failures so the remaining pages can still produce evidence.
    // The run always exits nonzero if any of these checks failed.
    try{assertLayout(m,name);}catch(e){layoutFailures.push({phase,error:e.message,layout:m});}
    assert(!win.isVisible()&&!win.isFocused(),'fixture window must stay hidden');return m;
  }
  async function capture(name){
    await settle();
    // Measurements only need layout, but screenshots must wait for a painted
    // frame after resetting the page's scroll position.
    await exec(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
    const img=await bounded(win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true}),'capture',10000);
    assert(!img.isEmpty(),'empty '+name);fs.writeFileSync(path.join(out,name),img.toPNG());captures.push(name);
  }
  async function pull(){host.update();await host.pending;changed();await settle();}
  async function type(selector,value){await exec(`(()=>{const i=document.querySelector(${JSON.stringify(selector)});if(!i)throw Error('missing_fixture_input');Object.getOwnPropertyDescriptor(i instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(i,${JSON.stringify(value)});i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}));})()`);await settle();}
  async function key(selector,key,expectedPage){
    const prevented=await exec(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.focus();const k=new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,cancelable:true});e.dispatchEvent(k);return k.defaultPrevented;})()`);
    await waitFor(`!!document.querySelector('#panel-${expectedPage}')`,'key_'+key);return prevented;
  }
  async function ready(selector,label){await waitFor(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&e.getClientRects().length>0;})()`,label);}
  try{
    await bounded(app.whenReady(),'app_ready',10000);checkpoint('native_ready');
    win=new BrowserWindow({width:210,height:40,show:false,frame:false,transparent:true,resizable:false,skipTaskbar:true,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,preload:path.resolve(__dirname,'../../ui/app/candidate-preload.cjs')}});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',e=>e.preventDefault());
    win.webContents.on('render-process-gone',()=>rendererErrors.push('render_process_gone'));
    win.webContents.on('console-message',(_e,details)=>{if(details.level==='error')rendererErrors.push('renderer_console_error');});
    checkpoint('window_created');
    const actualDisplay=screen.getPrimaryDisplay();let display=actualDisplay;
    // Island.page reapplies native geometry. Give it the same virtual work area
    // as the requested fixture viewport so later page IPC cannot restore 440.
    function viewport(width){
      const workWidth=width===440?1920:width===360?1366:width+16;
      const bounds={x:actualDisplay.workArea.x,y:actualDisplay.workArea.y,width:workWidth,height:1080};
      display={...actualDisplay,bounds,workArea:{...bounds}};island.apply();
    }
    island=new Island({window:win,screen:{getPrimaryDisplay:()=>display,getDisplayNearestPoint:()=>display,getCursorScreenPoint:()=>({x:display.bounds.x,y:display.bounds.y})},file:path.join(profile,'placement.json'),changed,passive:true});
    const summary={id:'server-ops',title:'服务器协作',state:'running',enabled:true,error:'',permissions:['net.peer','notify','hotkey','settings'],priority:95};
    raw={id:'server-ops',enabled:true,state:'running',error:'',servers:[{id:'fixture-server',name:'隔离测试服务器 · 非真实服务',online:true,allowed:true}],pairs:[],requests:[]};
    host=new ModuleHost({core:{call:async(action,fields)=>{
      if(action==='module_list')return {modules:[summary]};
      if(action==='module_view')return structuredClone(raw);
      assert(['module_action','module_config'].includes(action),'unexpected fixture Core action');
      actions.push(action+':'+(fields.name||''));return true;
    }},changed,expand:value=>island.set(value),hold:value=>island.hold(value),canCollapse:()=>island.holds===0,notify:()=>{}});
    raw.servers[0].telemetry={status:'ok',received_at:Math.floor(Date.now()/1000),sample:{version:1,sampled_at:Math.floor(Date.now()/1000),interval_seconds:10,cpu_percent:17.5,load_average:[.3,.2,.1],memory:{total_bytes:8589934592,available_bytes:4294967296,used_bytes:4294967296,used_percent:50},swap:{total_bytes:0,free_bytes:0,used_bytes:0,used_percent:null},disks:[{mount:'/',total_bytes:107374182400,used_bytes:32212254720,available_bytes:75161927680,used_percent:30}],network:[{interface:'fixture0',rx_bytes:1024,tx_bytes:2048,rx_bytes_per_second:512,tx_bytes_per_second:256}],uptime_seconds:183600,projects_configured:true,projects:[{id:'fixture-web',name:'隔离平台服务 · TEST ONLY',source:'systemd',state:'running',checked_at:Math.floor(Date.now()/1000),restart_count:0,http_status:null,latency_ms:null},{id:'fixture-worker',name:'隔离任务服务 · TEST ONLY',source:'systemd',state:'stopped',checked_at:Math.floor(Date.now()/1000),restart_count:1,http_status:null,latency_ms:null}],errors:[]}};
    function handle(channel,fn){ipcMain.handle(channel,async(e,...args)=>{
      if(e.sender!==win.webContents||e.senderFrame!==win.webContents.mainFrame)return {ok:false,error:'ipc_not_authorized'};
      try{return {ok:true,result:await fn(...args)};}catch{return {ok:false,error:'invalid_request'};}
    });}
    handle('candidate:page',name=>{if(!PAGES.includes(name))throw Error('invalid_request');island.page(name);pageCalls.push(name);changed();return true;});
    handle('candidate:toggle',value=>{island.set(value===true);changed();return true;});
    handle('candidate:input-focus',()=>true);
    handle('candidate:module-focus',value=>{host.focus(value===true);return true;});
    handle('candidate:drag',()=>true);
    handle('candidate:action',(action,fields)=>{
      if(action==='status')return snapshot();
      if(['module_list','module_view','module_action','module_config'].includes(action))return host.action(action,fields);
      if(action==='diagnostic'){actions.push(action);return {fixture:true};}
      throw Error('invalid_request');
    });
    const selection={id:'fixture-selection',files:[{name:'TEST-ONLY-待发送.txt',size:8}]};
    for(const channel of ['candidate:select','candidate:select-folders','candidate:stage'])handle(channel,()=>{actions.push(channel);return selection;});
    handle('candidate:send',()=>{actions.push('candidate:send');return {id:'fixture-sent'};});
    handle('candidate:open-inbox',()=>{actions.push('candidate:open-inbox');return true;});
    handle('candidate:quit',()=>{actions.push('candidate:quit');return true;});
    checkpoint('load_renderer');
    await bounded(win.loadFile(path.resolve(__dirname,'../../out/candidate/index.html')),'load_renderer',10000);
    checkpoint('renderer_loaded');
    await waitFor(`!!window.notchCandidate&&!!document.querySelector('.pill')`,'production_renderer');
    checkpoint('load_modules');await pull();
    checkpoint('default_home');
    await exec(`window.notchCandidate.toggle(true)`);await ready('#panel-home','default_home');
    // Use a desktop-sized native viewport for the invariant short Home check.
    viewport(440);await waitFor('innerWidth===440&&innerHeight===244','desktop_home_resize');
    const initialHome=await measure('home');assert.equal(initialHome.viewport.width,440);assert.equal(initialHome.viewport.height,244);
    checks.push({name:'default-home',layout:initialHome});
    const targets=['files:send','devices:sharing','devices:remote','server:status'];
    checkpoint('quick_actions');
    assert.deepEqual(await exec(`[...document.querySelectorAll('.home-grid [data-target]')].map(e=>e.dataset.target).sort()`),[...targets].sort());
    for(const target of targets){
      checkpoint('quick_'+target.replace(':','_'));
      await page('home');await exec(`document.querySelector('[data-target="${target}"]').click()`);
      await ready('#panel-'+target.split(':')[0],'quick_'+target);await settle();
      const selectors={'files:send':'.dropzone','devices:sharing':'[data-feature=kvm] select','devices:remote':'[data-feature=remote]','server:status':'[data-module="server-ops"]'};
      await ready(selectors[target],'quick_content_'+target);
      assert(await exec(`document.querySelector('[role=tabpanel] button[data-view="${target.split(':')[1]}"]').getAttribute('aria-pressed')==='true'`));
      if(target==='server:status')assert(!await exec(`!!document.querySelector('#panel-server .module-settings')`),'connection settings must not mount on Requests');
      if(target==='server:status'){assert.equal(await exec(`document.querySelectorAll('.metric-card').length`),4);assert.equal(await exec(`document.querySelectorAll('.server-project').length`),2);}
      checks.push({name:'quick-'+target,passed:true});
    }
    // Direct SDK calls must synchronize the native size, status and React page.
    checkpoint('sdk_page_roundtrip');
    await exec(`window.notchCandidate.page('settings')`);await ready('#panel-settings','sdk_page');
    assert.equal((await exec(`window.notchCandidate.action('status')`)).result.page,'settings');
    const beforeInvalid=win.getBounds();assert.equal((await exec(`window.notchCandidate.page('unknown-page')`)).ok,false);assert.deepEqual(win.getBounds(),beforeInvalid);
    checks.push({name:'sdk-page-roundtrip-and-invalid-page',passed:true});
    await page('home');
    checkpoint('new_file_route');
    const offer={id:'fixture-offer',peer:'fixture-peer',direction:'receive',names:['TEST-ONLY-新请求.txt'],total:8,done:0,state:'offered',error:'',updated:2};
    base.transfers.push(offer);changed();await ready('#panel-files .incoming','new_file_auto_route');
    assert(!await exec(`document.activeElement?.matches('input,textarea,select')`));
    checks.push({name:'new-file-routes-to-incoming-without-focus',passed:true});
    await page('home');changed();await settle();await ready('#panel-home','same_offer_must_not_reroute');
    checkpoint('background_captcha_route');
    const image=await exec(`(()=>{const c=document.createElement('canvas');c.width=240;c.height=64;const x=c.getContext('2d');x.fillStyle='#eee';x.fillRect(0,0,240,64);x.fillStyle='#222';x.font='26px sans-serif';x.fillText('TEST ONLY',28,43);return c.toDataURL('image/png').split(',')[1];})()`);
    raw.requests=[{server:'fixture-server',id:'fixture-captcha',revision:1,job_id:'fixture-job',job_name:'隔离测试 · 非真实验证码',state:'pending',expires:Math.floor(Date.now()/1000)+600,failures:0,image_mime:'image/png',image_base64:image}];
    await pull();await ready('#panel-server [data-answer]','background_captcha_auto_route');
    assert(!await exec(`document.activeElement?.matches('[data-answer]')`));assert(!win.isFocused());
    checks.push({name:'background-captcha-routes-without-focus',passed:true});
    // Every existing feature group has a reachable page/subpage. Buttons are
    // inspected, never allowed to start host setup, a real transfer or updater.
    const required={status:'.server-dashboard',widgets:'.widget-tools',send:'.dropzone',incoming:'.incoming button',history:'.transfer',list:'.device-menu summary',sharing:'[data-feature=kvm] select',remote:'[data-feature=remote]',pairing:'textarea',requests:'[data-answer]',connect:'.module-settings textarea',general:'input[type=checkbox]',updates:'button',modules:'input[type=checkbox]',about:'button'};
    checkpoint('subpage_entries');
    for(const name of PAGES){
      await page(name);
      if(VIEWS[name]){
        assert.deepEqual(await exec(`[...document.querySelectorAll('#panel-${name} button[data-view]')].map(e=>e.dataset.view)`),VIEWS[name]);
        for(const sub of VIEWS[name]){
          checkpoint('entry_'+name+'_'+sub);
          await view(sub);await ready('#panel-'+name+' '+required[sub],'entry_'+name+'_'+sub);
          if(name==='devices'&&sub==='list'){
            await exec(`document.querySelector('#panel-devices .device-menu summary').click()`);await ready('#panel-devices .device-menu button','device_menu_entry');
          }
          if(name==='devices'&&sub==='remote'&&process.platform==='win32'){
            assert(await exec(`document.querySelector('#panel-devices .host-options').open===false`));
            await exec(`document.querySelector('#panel-devices .host-options summary').click()`);await ready('#panel-devices .host-options button','host_settings_entry');
          }
          checks.push({name:name+':'+sub,layout:await measure(name)});
        }
      }
      await measure(name);
    }
    // Staging is isolated but goes through the real SDK; switching pages keeps it.
    checkpoint('file_selection_retention');
    await page('files');await view('send');await exec(`document.querySelector('.dropzone').click()`);await settle();
    await page('settings');await page('files');await view('send');
    assert(await exec(`document.querySelector('#panel-files').textContent.includes('TEST-ONLY-待发送.txt')`));
    checks.push({name:'selected-file-survives-page-switch',passed:true});
    // Exercise the production tab handlers; no physical/global keys are sent.
    checkpoint('tab_keyboard');await page('home');
    for(const [from,keyName,to] of [['home','ArrowRight','files'],['files','ArrowLeft','home'],['home','ArrowLeft','settings'],['settings','ArrowRight','home'],['home','End','settings'],['settings','Home','home']]){
      await key('#tab-'+from,keyName,to);assert.equal(await exec(`document.activeElement.id`),'tab-'+to);await measure(to);
    }
    checks.push({name:'tabs-arrows-home-end-wrap',passed:true});
    checkpoint('input_keyboard');await page('server');await view('connect');
    for(const keyName of ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'])assert.equal(await key('#panel-server textarea',keyName,'server'),false,'input navigation was intercepted');
    checks.push({name:'text-input-keeps-navigation-keys',passed:true});
    await exec(`document.activeElement.blur()`);await page('home');
    checkpoint('shortcut_focus');host.activate();await ready('#panel-server [data-answer]','ctrl_alt_c_route');
    await waitFor(`document.activeElement?.matches('[data-answer]')===true`,'ctrl_alt_c_focus');
    await type('[data-answer]','TEST-ONLY-PRESERVE');
    // A background RDP prompt must leave an active captcha editor and its draft
    // intact. After that draft is explicitly cleared, a fresh idle prompt routes.
    checkpoint('rdp_protected_editor');base.remote={...base.remote,platform:'linux',engine_ready:true,credential:true,username_hint:'TEST-ONLY-USER',controller:{peer:'fixture-peer',state:'ready'}};changed();await settle();
    assert(await exec(`!!document.querySelector('#panel-server')&&document.activeElement?.matches('[data-answer]')&&document.querySelector('[data-answer]').value==='TEST-ONLY-PRESERVE'`),'background RDP prompt changed an active captcha editor');
    changed();await settle();
    assert(await exec(`document.querySelector('#panel-server [data-answer]')?.value==='TEST-ONLY-PRESERVE'`),'repeated status lost the active captcha draft');
    await type('[data-answer]','');await exec(`document.activeElement.blur()`);
    base.remote={...base.remote,credential:false,controller:null};changed();await settle();await page('home');
    checkpoint('rdp_idle_route');base.remote={...base.remote,credential:true,controller:{peer:'fixture-peer',state:'ready'}};changed();await settle();
    await ready('#panel-devices [data-feature=remote] input[type=password]','rdp_credentials_route');
    base.remote={...base.remote,credential:false,controller:null};changed();await settle();
    checks.push({name:'shortcut-focus-rdp-protects-editing-and-routes-when-idle',passed:true});
    // Five pages at desktop, UOS width and the narrow stress width. Each remains
    // a real hidden native window; presets are labelled as simulated viewports.
    const layouts=[];
    for(const width of [440,360,300])for(const name of PAGES){
      checkpoint('capture_'+width+'_'+name);
      viewport(width);
      await page(name);if(VIEWS[name])await view(VIEWS[name][0]);
      island.apply();await waitFor(`innerWidth===${width}&&innerHeight===${HEIGHTS[name]}`,'native_preset_resize');
      const before=await measure(name),nav=before.nav_bounds;
      assert.equal(before.viewport.width,width,'actual viewport must match the named preset');
      assert.equal(before.viewport.height,HEIGHTS[name],'actual viewport must match the page height');
      await exec(`(()=>{const p=document.querySelector('[role=tabpanel]');for(const e of [document.querySelector('.body'),p,...p.querySelectorAll('*')].filter(Boolean))if(e.scrollHeight>e.clientHeight+1&&/^(auto|scroll)$/.test(getComputedStyle(e).overflowY))e.scrollTop=e.scrollHeight;})()`);await settle();
      const after=await measure(name);assert.equal(after.viewport.width,width,'internal scrolling changed the preset width');assert(Math.abs(after.nav_bounds.y-nav.y)<=1,'internal scroll moved fixed navigation');
      await exec(`for(const e of document.querySelectorAll('.body,[role=tabpanel], [role=tabpanel] *'))e.scrollTop=0`);await settle();
      const filename=`${width===440?'desktop':width===360?'uos-width':'narrow'}-${name}-${width}.png`;await capture(filename);
      assert.equal(await exec('innerWidth'),width,'page IPC changed the preset width during capture');
      layouts.push({preset_width:width,simulated_viewport:true,page:name,native_bounds:win.getBounds(),...before});
    }
    assert.deepEqual(rendererErrors,[]);assert(PAGES.every(p=>pageCalls.includes(p)));
    if(layoutFailures.length)throw Error('layout_checks_failed_'+layoutFailures.length);
    checkpoint('complete');
    const report={passed:true,platform:process.platform,production_renderer:true,sandboxed:true,hidden_native_window:true,fixture_data:true,real_server_acceptance:false,production_app_started:false,physical_keyboard_verified:false,shortcut_callback_verified:true,native_global_shortcut_verified:false,checks,layouts,captures,fixture_actions:actions};
    fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
    host.close();island.close();win.destroy();app.quit();
  }catch(e){
    const report={passed:false,platform:process.platform,fixture_data:true,production_app_started:false,error:e.message,last_checkpoint:phase,completed_checks:checks.map(c=>c.name),captures,layout_failures:layoutFailures};
    fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
    host?.close();island?.close();win?.destroy();app.exit(1);
  }
}

module.exports={PAGES,VIEWS,HEIGHTS,measureLayout,assertLayout};
// Electron's default-app loader does not consistently set require.main to its
// entry module. Node imports remain side-effect free for the unit tests.
if(process.versions.electron&&process.type==='browser')void mainNative();
else if(require.main===module)runNative();
