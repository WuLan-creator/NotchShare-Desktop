'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const startup=require('../ui/app/startup.cjs');
test('development launches cannot register login startup',()=>{assert.deepEqual(startup.get({},''),{available:false,enabled:false});assert.throws(()=>startup.set({},'',true),/not_installed/);});
test('startup arguments retain spaces and desktop files do not invoke a shell',()=>{const text=startup.desktop('/tmp/NotchShare Candidate %d');assert.match(text,/%%d/);assert.match(text,/"--install-root"/);assert.doesNotMatch(text,/sh -c|ELECTRON_RUN_AS_NODE/);assert.equal(startup.winQuote('C:\\with spaces\\'),'"C:\\with spaces\\\\"');});
test('own startup can be disabled without touching another entry',()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'ns-startup-'));let saved;
  try{fs.mkdirSync(path.join(root,'updater'));fs.writeFileSync(path.join(root,'current.json'),'{"version":6}');fs.writeFileSync(path.join(root,'release-public.pem'),'TEST PUBLIC PLACEHOLDER');const config=path.join(root,'config');fs.mkdirSync(path.join(config,'autostart'),{recursive:true});const other=path.join(config,'autostart/other.desktop');fs.writeFileSync(other,'KEEP');const app={getPath:()=>config,setLoginItemSettings:s=>{saved=s;},getLoginItemSettings:()=>({openAtLogin:!!saved?.openAtLogin,launchItems:saved?.openAtLogin&&saved.args?[{name:saved.name,path:saved.path,args:saved.args.filter(s=>!s.startsWith('--')),scope:'user',enabled:saved.enabled}]:[]})};assert.equal(startup.get(app,root).enabled,false);assert.equal(startup.set(app,root,true).enabled,true);if(process.platform==='win32')assert.deepEqual(saved.args,[path.join(root,'updater/desktop.cjs'),'--install-root',root]);assert.equal(startup.set(app,root,false).enabled,false);assert.equal(fs.readFileSync(other,'utf8'),'KEEP');if(process.platform==='win32')assert.equal(saved.name,'NotchShareCandidate');
  }finally{fs.rmSync(root,{recursive:true});}
});

test('Windows named login item cannot borrow another entry or ignore task-manager disabling',()=>{
  const root='C:\\Apps With Spaces\\NotchShare',item={name:'NotchShareCandidate',scope:'user',enabled:true,path:root+'\\runtime\\electron.exe',args:[root+'\\updater\\desktop.cjs',root]};
  const state={openAtLogin:false,executableWillLaunchAtLogin:true,launchItems:[item]};
  assert(startup.winEnabled(state,root));
  for(const change of [{name:'OtherApp'},{scope:'machine'},{enabled:false},{path:'C:\\Other\\electron.exe'},{args:[root+'\\releases\\21\\ui\\app\\candidate.cjs',root]},{args:[root+'\\updater\\desktop.cjs','C:\\Other']}])assert.equal(startup.winEnabled({...state,launchItems:[{...item,...change}]},root),false);
});
