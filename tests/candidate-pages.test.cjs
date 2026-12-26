'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {EventEmitter}=require('node:events');
const {PAGES,assertLayout}=require('../tools/candidate/pages_gui_test.cjs');

function preload(){
  const ipc=new EventEmitter(),calls=[];let sdk;
  ipc.invoke=async(channel,...args)=>{calls.push([channel,...args]);return {ok:true,result:true};};
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../ui/app/candidate-preload.cjs'),'utf8'),{
    require:name=>{
      assert.equal(name,'electron');return {ipcRenderer:ipc,contextBridge:{exposeInMainWorld:(name,value)=>{assert.equal(name,'notchCandidate');sdk=value;}},webUtils:{getPathForFile:()=>assert.fail('no native file should be accessed')}};
    },
  });
  return {sdk,ipc,calls};
}

test('production preload routes every fixed page through candidate:page',async()=>{
  const {sdk,calls}=preload();
  for(const page of PAGES)assert.equal((await sdk.page(page)).ok,true);
  assert.deepEqual(calls,PAGES.map(page=>['candidate:page',page]));
});

test('text-input holds use a separate IPC channel from module focus',async()=>{
  const {sdk,calls}=preload();
  await sdk.inputFocus(true);await sdk.moduleFocus(true);await sdk.inputFocus(false);await sdk.moduleFocus(false);
  assert.deepEqual(calls,[['candidate:input-focus',true],['candidate:module-focus',true],['candidate:input-focus',false],['candidate:module-focus',false]]);
});

test('production update subscription carries programmatic page state and unsubscribes',()=>{
  const {sdk,ipc}=preload(),received=[];
  const off=sdk.onUpdate(state=>received.push(state.page));
  ipc.emit('candidate:update',{}, {expanded:true,page:'server'});
  ipc.emit('candidate:update',{}, {expanded:true,page:'devices'});
  off();ipc.emit('candidate:update',{}, {expanded:true,page:'home'});
  assert.deepEqual(received,['server','devices']);assert.equal(ipc.listenerCount('candidate:update'),0);
});

test('server settings show pending codes immediately and keep the optional invitation form collapsed',()=>{
  const esbuild=require('esbuild'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server'),Module=require('node:module');
  const result=esbuild.buildSync({entryPoints:[path.resolve(__dirname,'../modules/server-ops/ui/Settings.tsx')],bundle:true,write:false,platform:'node',format:'cjs',external:['react','react/*'],logLevel:'silent'});
  const compiled=new Module(path.join(__dirname,'in-memory-pages-settings.cjs'),module);compiled.filename=compiled.id;compiled.paths=module.paths;compiled._compile(result.outputFiles[0].text,compiled.filename);
  const props={summary:{id:'server-ops',title:'隔离测试',enabled:true,state:'running',error:'',permissions:[]},view:{id:'server-ops',enabled:true,state:'running',error:'',servers:[],pairs:[],requests:[]},sdk:{action:()=>assert.fail('static render must not call IPC'),moduleFocus:()=>assert.fail('static render must not request focus')},focusRequest:0,report:()=>{},standalone:true};
  const html=renderToStaticMarkup(React.createElement(compiled.exports.Settings,props));
  assert.match(html,/<div class="module-settings">/);assert.match(html,/<details><summary>[^<]+<\/summary><form>/);assert(!html.includes('data-server-pairing'));assert(!html.includes('data-answer'));
  const pending=renderToStaticMarkup(React.createElement(compiled.exports.Settings,{...props,view:{...props.view,pairs:[{id:'test',name:'test site',code:'123456'}]}}));
  assert.match(pending,/<output class="code">123456<\/output>/);
  assert(pending.indexOf('data-pair-confirm')<pending.indexOf('<details>'));
  const legacy=renderToStaticMarkup(React.createElement(compiled.exports.Settings,{...props,standalone:false}));
  assert(legacy.includes('<details'));assert(legacy.includes('<summary'));
});

function layout(page='home'){
  const height=page==='home'?244:page==='server'?420:380,navY=height-53;
  return {
    page,panels:[{id:'panel-'+page,page,tag:'SECTION',labelledby:'tab-'+page}],
    tabs:PAGES.map((p,i)=>({id:'tab-'+p,page:p,controls:'panel-'+p,selected:String(p===page),tabindex:p===page?0:-1,bounds:{x:10+i*84,y:navY+5,width:80,height:40}})),
    viewport:{width:440,height},panel_bounds:{x:1,y:39,width:438,height:navY-39},scrollport_bounds:{x:1,y:39,width:438,height:navY-39},nav_bounds:{x:1,y:navY,width:438,height:52},
    horizontal_overflow:false,outer_scroll:false,scroll_leaks:[],scrollable:[],document_scroll:0,features:[],radii:[26,26,26,26],sandboxed:true,
  };
}

test('native pagination assertions accept a short Home and scrolling inside a detail page',()=>{
  assertLayout(layout(),'home');const m=layout('files');m.scrollable=['body'];assertLayout(m,'files');
  const server=layout('server');server.features=['server-ops'];assertLayout(server,'server');
  const modules=layout('settings');modules.features=['modules'];assertLayout(modules,'settings');
});

test('native pagination assertions reject mounted off-page content and multiple active tabs',()=>{
  const stacked=layout();stacked.panels.push({id:'panel-devices',page:'devices',tag:'SECTION',labelledby:'tab-devices'});
  assert.throws(()=>assertLayout(stacked,'home'),/only the current page/);
  const extraTab=layout();extraTab.tabs[1].selected='true';assert.throws(()=>assertLayout(extraTab,'home'));
  const featureLeak=layout();featureLeak.features=['kvm'];assert.throws(()=>assertLayout(featureLeak,'home'),/another page feature/);
  const serverLeak=layout('settings');serverLeak.features=['server-ops'];assert.throws(()=>assertLayout(serverLeak,'settings'),/another page feature/);
});

test('native pagination assertions reject Home scrolling, outer scrolling and detached scrollports',()=>{
  const home=layout();home.scrollable=['body'];assert.throws(()=>assertLayout(home,'home'),/Home must not need/);
  const outer=layout('server');outer.outer_scroll=true;assert.throws(()=>assertLayout(outer,'server'),/only the current page interior/);
  const leak=layout('files');leak.scroll_leaks=['old-long-page'];assert.throws(()=>assertLayout(leak,'files'),/current panel/);
});

test('native pagination assertions reject clipped tabs, moving content over navigation and old corner scaling',()=>{
  const clipped=layout();clipped.tabs[4].bounds.x=440;assert.throws(()=>assertLayout(clipped,'home'),/fixed navigation/);
  const overlap=layout('devices');overlap.scrollport_bounds.height+=60;assert.throws(()=>assertLayout(overlap,'devices'),/overlap navigation/);
  const corners=layout();corners.radii.fill(18*244/760);assert.throws(()=>assertLayout(corners,'home'),/440 x 244 baseline/);
  const overflow=layout();overflow.horizontal_overflow=true;assert.throws(()=>assertLayout(overflow,'home'),/overflow horizontally/);
});
