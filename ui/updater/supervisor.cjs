'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {atomic,verify,verifyFile,extract}=require('./common.cjs');
const {launch}=require('./launch.cjs');
const {execFileSync}=require('node:child_process');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function alive(pid){try{process.kill(pid,0);return true;}catch(error){return error.code==='EPERM';}}

async function stopOwned(child){
  if(!child||!Number.isSafeInteger(child.pid)||child.pid<=0)return;
  const windows=process.platform==='win32';
  const target=!windows&&alive(-child.pid)?-child.pid:child.pid;
  if(target>0&&child.exitCode!==null&&child.exitCode!==undefined)return;
  if(!alive(target))return;
  try{
    if(windows)execFileSync('taskkill',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true,timeout:3000});
    else process.kill(target,'SIGTERM');
  }catch{
    try{child.kill();}catch{}
  }
  for(let n=0;n<40&&alive(target);n++)await sleep(50);
  if(alive(target)){
    try{process.kill(target,'SIGKILL');}catch{}
    for(let n=0;n<20&&alive(target);n++)await sleep(50);
  }
  if(alive(target))throw new Error('update_process_still_running');
}

async function activate(request,dependencies={}){
  const root=path.resolve(request.root),pointer=path.join(root,'current.json');
  const releases=path.join(root,'releases'),lock=path.join(root,'.update.lock');
  let descriptor;
  try{descriptor=fs.openSync(lock,'wx',0o600);}
  catch(error){if(error.code==='EEXIST')throw new Error('update_locked');throw error;}
  let previous,versionDir,stage,child,health;
  let installed=false,switched=false,activated=false,failedStop=false;
  try{
    previous=JSON.parse(fs.readFileSync(pointer,'utf8'));
    const publicKey=fs.readFileSync(path.join(root,'release-public.pem'));
    const {manifest,asset}=verify(request.envelope,publicKey,{platform:process.platform,arch:process.arch,current:previous.version,runtime:'45.2.1'});
    verifyFile(request.archive,asset);
    versionDir=path.join(releases,String(manifest.version));
    if(manifest.version===previous.previous)throw new Error('update_version_exists');
    fs.mkdirSync(releases,{recursive:true,mode:0o700});
    stage=fs.mkdtempSync(path.join(releases,'.update-'));
    const candidate=path.join(stage,'candidate');
    extract(request.archive,candidate);
    if(fs.lstatSync(versionDir,{throwIfNoEntry:false}))fs.renameSync(versionDir,path.join(stage,'previous-attempt'));
    fs.renameSync(candidate,versionDir);
    installed=true;
    if(dependencies.prepared)dependencies.prepared();
    if(request.parent_pid){for(let i=0;i<100&&alive(request.parent_pid);i++)await sleep(100);if(alive(request.parent_pid))throw new Error('update_parent_still_running');}
    const nonce=crypto.randomBytes(24).toString('hex'),healthDir=path.join(root,'.health');fs.mkdirSync(healthDir,{recursive:true,mode:0o700});
    health=path.join(healthDir,nonce+'.json');
    atomic(pointer,{version:manifest.version,previous:previous.version});switched=true;
    child=(dependencies.launch||launch)(root,manifest.version,{NOTCH_UPDATE_HEALTH_FILE:health,NOTCH_UPDATE_HEALTH_TOKEN:nonce});
    if(child.on)child.on('error',()=>{});
    const deadline=Date.now()+(dependencies.timeoutMs||30000);let healthy=false;
    while(Date.now()<deadline){
      try{const report=JSON.parse(fs.readFileSync(health,'utf8'));healthy=report.nonce===nonce&&report.version===manifest.version&&report.core===true&&report.renderer===true;if(healthy)break;}catch{}
      if(child.exitCode!==null&&child.exitCode!==undefined)break;
      await sleep(100);
    }
    if(!healthy)throw new Error('update_health_failed');
    fs.unlinkSync(health);
    atomic(path.join(root,'last-update.json'),{state:'completed',version:manifest.version,time:Date.now()});
    activated=true;
    if(child.unref)child.unref();
    return {ok:true,version:manifest.version};
  }catch(error){
    if(!installed)throw error;
    let failure=error;
    try{await stopOwned(child);}catch(stopError){failedStop=true;failure=stopError;}
    if(switched){
      atomic(pointer,previous);
      switched=false;
      if(!failedStop){
        const old=(dependencies.launch||launch)(root,previous.version,{});
        if(old.on)old.on('error',()=>{});
        if(old.unref)old.unref();
      }
    }
    atomic(path.join(root,'last-update.json'),{state:failedStop?'rollback_pending':'rolled_back',
      version:previous.version,failedVersion:Number(path.basename(versionDir)),error:/^update_[a-z_]+$/.test(failure.message)?failure.message:'update_failed',time:Date.now()});
    throw failure;
  }finally{
    try{
      if(installed&&!activated&&!switched&&!failedStop)fs.rmSync(versionDir,{recursive:true,force:true,maxRetries:2});
      if(stage)fs.rmSync(stage,{recursive:true,force:true,maxRetries:2});
      if(health&&!activated)fs.rmSync(health,{force:true});
    }finally{
      fs.closeSync(descriptor);
      if(!failedStop)fs.unlinkSync(lock);
    }
  }
}
if(require.main===module){let raw='';process.stdout.on('error',()=>{});process.stdin.setEncoding('utf8');process.stdin.on('data',part=>{raw+=part;if(raw.length>65536)process.exit(1);});process.stdin.on('end',()=>{try{activate(JSON.parse(raw),{prepared:()=>process.stdout.write('ready\n')}).catch(()=>{process.exitCode=1;});}catch{process.exitCode=1;}});}
module.exports={activate};
