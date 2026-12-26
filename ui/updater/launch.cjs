'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
function launch(root,version,extraEnv={}){
  const runtime=path.join(root,'runtime',process.platform==='win32'?'electron.exe':'electron');
  const entry=path.join(root,'releases',String(version),'ui/app/candidate.cjs');
  if(!fs.statSync(entry,{throwIfNoEntry:false})?.isFile())throw new Error('release_missing');
  const env={...process.env,...extraEnv,NOTCH_INSTALL_ROOT:root,NOTCH_RELEASE_VERSION:String(version)};delete env.ELECTRON_RUN_AS_NODE;
  const log=fs.openSync(path.join(root,'launch.log'),'a',0o600);
  const child=spawn(runtime,[entry],{cwd:root,env,detached:true,windowsHide:true,stdio:['ignore',log,log]});
  fs.closeSync(log);return child;
}
if(require.main===module){try{const i=process.argv.indexOf('--root');if(i<0)throw new Error('root_required');const root=path.resolve(process.argv[i+1]),state=JSON.parse(fs.readFileSync(path.join(root,'current.json'),'utf8'));if(!Number.isSafeInteger(state.version)||state.version<1)throw new Error('invalid_version');const child=launch(root,state.version);child.on('error',()=>{process.exitCode=1;});child.unref();}catch{process.stderr.write('candidate_launch_failed\n');process.exitCode=1;}}
module.exports={launch};
