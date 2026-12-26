'use strict';
// Real application, native core and sandboxed renderer. Disposable profile,
// no access to the installed instance, no screen capture outside our window.
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const source=path.resolve(__dirname,'../..');
const root=process.env.NOTCH_QA_ROOT?fs.realpathSync(process.env.NOTCH_QA_ROOT):source;
const dir=path.resolve(process.env.NOTCH_SHOTS||path.join(source,'.local','workspace-shots'));
const tmp=process.platform==='win32'?os.tmpdir():'/tmp';
const profile=fs.realpathSync(process.env.NOTCH_QA_PROFILE);
if(path.dirname(profile)!==fs.realpathSync(tmp)||!/^ns-work-[\w-]{6}$/.test(path.basename(profile))||fs.readdirSync(profile).length)throw Error('test_profile_required');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const log={steps:[],problems:[],platform:process.platform,sandbox:false};
fs.mkdirSync(dir,{recursive:true});
const store=path.join(profile,'eIsland_store');
fs.mkdirSync(store);
const pages=['todo','aiChat','notchShare','websiteStatus','serverStatus','toolbox'];
fs.writeFileSync(path.join(store,'notchshare-page-layout.json'),JSON.stringify(pages.map(id=>({id,visible:true}))));
Object.assign(process.env,{NOTCH_CANDIDATE_DATA:profile,NOTCH_WORKSPACE:'1',NOTCH_QA_HIDDEN:'1',NOTCH_QA_RELEASE:'1',NOTCH_EISLAND_TEST:'1',NOTCH_RELEASE_VERSION:process.env.NOTCH_QA_VERSION||'100'});
delete process.env.NOTCH_INSTALL_ROOT;delete process.env.NOTCH_UPDATE_HEALTH_FILE;delete process.env.NOTCH_UPDATE_HEALTH_TOKEN;
delete process.env.NOTCH_TEST_LAN;
delete process.env.NOTCH_STUDIO_ATTACHED;
delete process.env.NOTCH_BACKGROUND;
process.env.NOTCH_TEST_NEARBY_PORT='disabled';
process.env.NOTCH_CORE_EXECUTABLE=require('./qa-core.cjs').installedCore();
if(process.env.NOTCH_QA_ROOT){
  const packaged=path.join(root,'target/release',process.platform==='win32'?'notchd.exe':'notchd');
  if(!fs.lstatSync(packaged).isFile()||!fs.readFileSync(packaged).equals(fs.readFileSync(process.env.NOTCH_CORE_EXECUTABLE)))
    throw Error('desktop_test_build_mismatch');
}
const layout=process.env.NOTCH_QA_SCREEN_SET==='1'?require('./workspace-arrangement.cjs'):null;
layout?.prepare();
const check=(v,label)=>{if(!v)throw Error(label);};
const file=path.join(dir,'result.json');
const expectIsland=Number(process.env.NOTCH_RELEASE_VERSION)>=103;
const islandURL=require('node:url').pathToFileURL(path.join(root,'ui/app/island-studio/index.html')).href;
let main,island,unexpectedShow=false;
function checkWindows(desktop,label){
  const windows=BrowserWindow.getAllWindows();
  check(!unexpectedShow&&windows.every(w=>!w.isVisible()),'qa_window_must_remain_hidden');
  check(windows.length===Number(desktop)+Number(expectIsland)&&
    (!desktop||windows.includes(main))&&(!expectIsland||
      (windows.includes(island)&&island!==main&&island.webContents.getURL()===islandURL)),label);
}
async function checkIsland(){
  await until(()=>{
    island=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===islandURL);
    return island&&!island.webContents.isLoadingMainFrame();
  },'missing_release_island');
  checkWindows(true,'startup_windows');
  const ok=await island.webContents.executeJavaScript(`(async()=>{
    const find=s=>document.querySelector(s);
    if(window.require||window.process||!window.studio?.release||!window.studio.live||
       !find('[data-act=live-desktop]')||!find('input.text')||!find('[data-act=theme]'))return false;
    for(const pane of ['alerts','files','tasks','clip']){
      const tab=find('.nav [data-act='+pane+']');
      if(!tab)return false;
      tab.click();
      if(tab.getAttribute('aria-pressed')!=='true'||!find('.hero h1').textContent||
         /试用|trial/i.test(find('.hero p').textContent))return false;
      if((pane==='alerts'||pane==='files')&&!find('.events:not([hidden])')?.textContent)return false;
    }
    const list=await window.studio.live.history.list(0);
    if(!find('.clip-pocket:not([hidden])')||list.result?.rows?.length!==0)return false;
    find('[data-act=small]').click();
    return !!find('.strip:not([hidden])');
  })()`,true);
  check(ok,'island_content_or_history');
  log.island={hidden:true,sandbox:true,tabs:4,history:true};
}
const evaluate=js=>main.webContents.executeJavaScript(js,true);
async function fill(selector,value){
  await until(()=>query(selector),'missing input '+selector,5000);
  await evaluate('('+function(sel,value){
    const el=document.querySelector(sel);
    const t=el instanceof HTMLInputElement?HTMLInputElement:HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(t.prototype,'value').set.call(el,value);
    el.dispatchEvent(new Event('input',{bubbles:true}));el.blur();
  }.toString()+')('+JSON.stringify(selector)+','+JSON.stringify(value)+')');
  await delay(170);
}
const query=async selector=>evaluate('Boolean(document.querySelector('+JSON.stringify(selector)+'))');
async function until(condition,label,timeout=20000){
  const end=Date.now()+timeout;
  while(Date.now()<end){if(await condition())return;await delay(75);}
  throw Error(label);
}
async function click(selector){
  await until(()=>query(selector),'missing '+selector,6000);
  await evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
  await delay(160);
}
async function capture(name){
  await delay(230);
  await evaluate('document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))');
  check(!main.isVisible(),'qa_window_must_remain_hidden');
  const d=await evaluate('('+function(){
    const page=document.querySelector('#page'),modal=document.querySelector('dialog[open]');
    const shown=n=>n&&n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden';
    const alerts=Array.from(document.querySelectorAll('[role=alert]')).filter(shown).map(x=>x.textContent.trim().slice(0,70));
    const value=(modal||page||document.body).innerText.trim();
    return {width:innerWidth,height:innerHeight,overflow:page?Math.max(0,page.scrollWidth-page.clientWidth):0,
      label:document.querySelector('h1')?.innerText,alerts,chars:value.length,interactive:Array.from((modal||page||document.body).querySelectorAll('button,select,input,textarea')).filter(shown).length,
      sandbox:!window.require&&!window.process&&!!window.notchCandidate};
  }.toString()+')()');
  log.steps.push({name,...d});log.sandbox=d.sandbox;
  if(!d.sandbox||d.overflow>2||d.chars===0||d.alerts.some(a=>a.includes('页面载入失败')))log.problems.push(name);
  const picture=await main.webContents.capturePage();
  check(!picture.isEmpty(),'empty picture '+name);
  fs.writeFileSync(path.join(dir,name+'.png'),picture.toPNG());
  const preview=picture.resize({width:448,quality:'good'});fs.writeFileSync(path.join(dir,name+'-small.png'),preview.toPNG());
  fs.writeFileSync(file,JSON.stringify(log,null,2));
}
function nav(name){return click('[data-nav="'+name+'"]');}
async function run(){
  await until(()=>query('#window[data-app-window]'),'no desktop',30000);
  if(expectIsland)await checkIsland();
  if(layout&&process.env.NOTCH_QA_ONLY_LAYOUT==='1'){
    await nav('settings');await nav('sharing');
    await layout.exercise({capture,query,until,click,evaluate,delay,log});
    checkWindows(true,'layout_windows');
    log.singleWindow=true;
    if(log.problems.length)throw Error('audit_geometry_or_content');
    return;
  }
  await capture('01-home');
  await click('#head button');await capture('02-pair');
  check(await query('.pairMethods button:nth-child(2)[aria-pressed=true]'),'default_lan');
  await click('.pairMethods button:nth-child(3)');
  await until(()=>query('.tailCard .tailState'),'tailscale_missing');
  check(await evaluate("document.querySelector('.tailCard').textContent.includes('Tailscale')"),'tailscale_label');
  check(await query('.pairMethods button:nth-child(3)[aria-pressed=true]'),'wrong_pair_tab');
  await capture('02-tailscale');
  await click('.pairMethods button:nth-child(1)');
  await until(()=>query('.pairBody details[open] textarea'),'missing_invite');
  await capture('03-invite');
  await click('.pairBody details:nth-of-type(2) summary');await capture('04-numbers');
  await click('dialog .dialogTop button');
  await nav('transfer');await capture('05-files');
  await click('#page .choices button:nth-child(2)');await capture('06-incoming');
  await click('#page .choices button:nth-child(3)');await capture('07-history');
  await nav('clip');await capture('08-clipboard');
  await nav('todo');await capture('09-todo');
  await fill('input.expand-todo-input','测试提醒');
  await click('button.expand-todo-add');await until(()=>query('[data-deadline-picker]'),'deadline',4000);
  await capture('09-deadline');
  await click('[data-deadline-picker] button.settings-button:not([data-confirm-deadline])');
  await nav('ai');await capture('10-ai');
  check(await evaluate("document.querySelector('.max-expand-chat').clientWidth>document.querySelector('#page').clientWidth*0.74"),'chat_width');
  await nav('site');await capture('11-site');
  await click('[data-site-tab=requests]');await capture('12-requests');
  await nav('ssh');await capture('13-ssh');
  await nav('tools');await capture('14-tools');
  for(let i=0;i<7;i++){
    await click('#page .tools button:nth-child('+(i+1)+')');
    await capture((15+i)+'-tool');
    if(i===3){
      await click('[data-wallpaper-apply]');
      await until(()=>query('[data-wallpaper-result=applied]'),'wallpaper write',5000);
      await until(()=>evaluate('!!document.querySelector("#rail img.railImage")?.naturalWidth'),'wallpaper render',5000);
      await capture('18-applied');
    }
    await click('#head button');
  }
  await nav('settings');await capture('22-general');
  let index=23;
  for(const name of ['look','island','layout','sharing','bell','sources','models','updates','help']){
    await nav(name);await capture(index+++'-'+name);
    if(name==='sharing'&&layout)await layout.exercise({capture,query,until,click,evaluate,delay,log});
    if(name==='updates'){
      check(!await query('#releaseKey'),'unrequested_credential');
      const automatic=()=>evaluate("document.querySelector('[data-updates] [role=switch]').getAttribute('aria-checked')");
      check(await automatic()==='true','automatic_default');
      await click('[data-updates] [role=switch]');
      await until(async()=>await automatic()==='false','disable_automatic');
      await click('[data-updates] [role=switch]');
      await until(async()=>await automatic()==='true','restore_automatic');
      if(await query('[data-release-access]')){
      await click('[data-release-access]');
      check(await query('input#releaseKey[type=password][autocomplete=off]'),'access_missing');
      await capture('30-authorization');
      await click('[data-release-access]');
      check(!await query('#releaseKey'),'access_still_open');
      }else{
        check(await evaluate("document.querySelector('[data-updates]').textContent.includes('NotchShare-Desktop')"),'public_channel_missing');
        await capture('30-public-update');
      }
      log.updateControls=true;
    }
    if(name==='models'){
      await click('[data-model-provider-custom]');await capture('29-provider');
      await click('.notch-provider-back');
    }
    if(name==='sources'){
      await click('[data-site-management] > details:last-of-type > summary');
      await capture('28-addresses');
      await click('#page>.choices button:nth-child(2)');await capture('28-hosts');
      await click('.ssh-empty-state button');await capture('28-add-host');
      await click('[data-ssh-close-setup]');
      await click('#page>.choices button:nth-child(3)');await capture('28-service');
    }
  }
  await nav('look');await click('#page .box .row:first-child .choices button:last-child');await capture('32-dark');
  await click('#rail .settingsBrand button');await nav('devices');await capture('33-home-dark');
  main.setSize(790,565);await capture('34-small');
  await nav('settings');await nav('layout');
  await click('#page [role=switch]');await click('#rail .settingsBrand button');
  check(!await query('[data-nav="todo"]'),'visibility');
  await nav('settings');await nav('layout');await click('#page [role=switch]');await click('#rail .settingsBrand button');
  check(await query('[data-nav="todo"]'),'re-enable');
  checkWindows(true,'extra_window');
  await nav('ssh');await capture('35-shrink-ssh');
  await nav('todo');await fill('input.expand-todo-input','保留未保存输入');
  await evaluate("window.notchCandidate.action('workspace_hide')");
  await delay(1450);
  check(!main.isDestroyed()&&await evaluate("document.querySelector('input.expand-todo-input').value==='保留未保存输入'"),'draft_lost');
  log.draftRetained=true;
  await fill('input.expand-todo-input','');
  await nav('transfer');
  const old=main;
  await evaluate("window.notchCandidate.action('workspace_hide')");
  await until(()=>old.isDestroyed(),'release',5000);
  checkWindows(false,'retained_window');
  const created=new Promise(resolve=>app.once('browser-window-created',(_,win)=>resolve(win)));
  app.emit('activate');
  main=await Promise.race([created,delay(5000).then(()=>null)]);
  check(!!main&&main!==old,'no_new_window');
  await until(()=>query('main[data-page=transfer]'),'restore_page',12000);
  checkWindows(true,'duplicate_restore');
  await main.webContents.capturePage();
  await delay(650);
  await capture('36-restored');
  check(await query('main[data-page=transfer]'),'unstable_restore');
  log.restored=true;
  log.singleWindow=true;
  if(log.problems.length)throw Error('audit_geometry_or_content');
}
app.on('browser-window-created',(_,win)=>{
  win.once('show',()=>{unexpectedShow=true;});
  if(main)return;main=win;
  layout?.observe(win);
  win.webContents.on('console-message',event=>{if(event.level==='error')console.error('renderer:',event.message.replace(/file:\/\/[^\s]+/g,'[app]').slice(0,200));});
  win.webContents.once('did-finish-load',()=>{
    run().then(()=>{log.ok=true;}).catch(async e=>{
      log.failure=e.message.slice(0,120);
      try{await capture('error');}catch{}
    }).finally(()=>{
      fs.writeFileSync(file,JSON.stringify(log,null,2));
      console.log(JSON.stringify({ok:!!log.ok,steps:log.steps.length,problems:log.problems,error:log.failure}));
      app.quit();
    });
  });
});
setTimeout(()=>{log.timeout=true;fs.writeFileSync(file,JSON.stringify(log,null,2));app.exit(2);},100000).unref();
process.on('uncaughtException',error=>{console.error('qa failure',error.message.slice(0,150),String(error.stack).split('\n')[1]);app.exit(1);});
require(path.join(root,'ui/app/candidate.cjs'));
