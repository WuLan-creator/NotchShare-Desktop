'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const root=path.resolve(__dirname,'..');
if(process.versions.electron){
 // Real Chromium layout in a hidden, non-focusable window with no external requests.
 const {app,BrowserWindow,session}=require('electron');
 app.whenReady().then(async()=>{
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,cb)=>cb({cancel:true}));
  const win=new BrowserWindow({show:false,focusable:false,width:650,height:390,useContentSize:true,webPreferences:{offscreen:true,sandbox:true,contextIsolation:true,nodeIntegration:false}});
  await win.loadFile(path.join(app.getPath('userData'),'fixture.html'));
  const results=[];
  for(const width of [650,480,390]){
   results.push(await win.webContents.executeJavaScript(`(()=>{
    const shell=document.querySelector('main');shell.style.width='${width}px';
    const q=s=>document.querySelector(s),r=s=>q(s).getBoundingClientRect(),b=r('[data-verification-submit]'),a=r('[data-answer]'),i=r('.module-image');
    const panel=q('[data-site-section]'),p=panel.getBoundingClientRect();
    const hit=s=>{const e=q(s),t=r(s);return e.contains(document.elementFromPoint(t.x+t.width/2,t.y+t.height/2))};
    return {width:${width},height:innerHeight,scroll:panel.scrollTop,sideBySide:i.right<=a.left,
      visible:[a,b].every(t=>t.height>0&&t.top>=p.top&&t.bottom<=Math.min(p.bottom,innerHeight))&&hit('[data-answer]')&&hit('[data-verification-submit]'),
      submitBottom:Math.ceil(b.bottom)};
   })()`));
  }
  process.stdout.write('GEOMETRY '+JSON.stringify(results)+'\n');win.destroy();app.quit();
 }).catch(()=>app.exit(1));
}else{
 const test=require('node:test'),assert=require('node:assert/strict');
 test('manual input and submit both fit above the fold of a 390px island without scrolling',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'notch-manual-layout-'));
  try{
   const React=require('react'),{renderToStaticMarkup}=require('react-dom/server'),Module=require('node:module');
   const build=require('esbuild').buildSync({entryPoints:[path.join(root,'modules/server-ops/ui/Expanded.tsx')],bundle:true,write:false,format:'cjs',platform:'node',external:['react','react/*']});
   const m=new Module(__filename,module);m.filename=__filename;m.paths=module.paths;m._compile(build.outputFiles[0].text,__filename);
   const server={id:'feed-local',name:'QA 网站',allowed:true,online:true,manualEnabled:true,manualOnline:true,websiteOrigin:'https://feed.example.invalid'};
   const view={servers:[server],requests:[{server:server.id,id:'test',revision:1,state:'pending',failures:0,expires:Date.now()/1000+120,job_name:'人工验证码',image_mime:'image/png',image_base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+jkQAAAAASUVORK5CYII='}],
    jobs:Array.from({length:64},(_,i)=>({server:server.id,job_id:String(i),job_name:'Job '+i,state:'running',updated_at:Date.now()/1000}))};
   const body=renderToStaticMarkup(React.createElement(m.exports.Expanded,{summary:{enabled:true},view,sdk:{},focusRequest:1,report:()=>{}}));
   const base=path.join(root,'ui/eisland/src/renderer/components');
   const css=['states/maxExpand/components/notchShare/notchShare.css','focused/wisland.css','focused/verification.css'].map(f=>fs.readFileSync(path.join(base,f),'utf8')).join('\n');
   // Reserve 120px for the native title and section tabs, with a full-size challenge image.
   fs.writeFileSync(path.join(tmp,'fixture.html'),`<!doctype html><meta charset="utf-8"><style>${css}
    *{box-sizing:border-box}body{margin:0}main{padding:120px 20px 14px;height:390px;overflow:hidden;display:flex}
    .wi-site-content{padding:10px;overflow:auto}.module-image img{width:180px;height:64px}</style>
    <main class="notchshare-native"><section class="wi-site-content" data-site-section="requests">${body}</section></main>`);
   const run=require('node:child_process').spawnSync(require('electron'),['--user-data-dir='+tmp,'--disable-background-networking','--disable-gpu',__filename],
    {cwd:root,encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:1024*1024});
   assert.equal(run.status,0);const match=/GEOMETRY (\[[^\r\n]+\])/.exec(run.stdout);assert(match);
   const rows=JSON.parse(match[1]);assert.equal(rows.length,3);
   for(const x of rows)assert(x.height===390&&x.scroll===0&&x.sideBySide&&x.visible,JSON.stringify(x));
  }finally{
   if(path.dirname(tmp)!==os.tmpdir()||!/^notch-manual-layout-/.test(path.basename(tmp)))throw Error('unexpected_fixture_directory');
   fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
 });
}
