'use strict';
// Only official, version-pinned, independently verified artifacts. Never take
// a URL, executable path, CLI arguments or an authentication key from IPC.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const {execFile,spawn}=require('node:child_process');
const execute=require('node:util').promisify(execFile);
const {pipeline}=require('node:stream/promises');
const {Transform}=require('node:stream');
const options={windowsHide:true,timeout:7000,maxBuffer:4*1024*1024,encoding:'utf8'};
const origin='https://pkgs.tailscale.com/stable/';
const sources={
  win32:[
    ['tailscale-setup-1.106.6-amd64.msi','9b7bef47bc3b6eb717118fc591413321eb0737c59b801c5347ec71dd25cab38b'],
    ['tailscale-setup-full-1.106.6.exe','ab034eff1f5b85f0d0ef884de7e9607178533e5d850207e77e2b4dbedfceb987']
  ],
  darwin:[['Tailscale-1.106.7-macos.pkg','f780fb344d96867fea5ba880237c632748454b100d13ac0fe8785d7fedb6859d']],
  linux:[['debian/pool/tailscale_1.106.6_amd64.deb','b6be8819e3c19ce4eaa9abb0e65a7bf4bd795087232f03499fb1320b09492603']]
};
const external={
  win32:'https://tailscale.com/download/windows',
  darwin:'https://apps.apple.com/app/tailscale/id1475387142',
  linux:'https://tailscale.com/download/linux'
};
function cli(platform=process.platform) {
  const files={
    win32:[path.win32.join(process.env.ProgramW6432||process.env.ProgramFiles||'C:\\Program Files','Tailscale','tailscale.exe')],
    darwin:['/Applications/Tailscale.app/Contents/MacOS/Tailscale','/usr/local/bin/tailscale','/opt/homebrew/bin/tailscale'],
    linux:['/usr/bin/tailscale','/usr/local/bin/tailscale']
  };
  return files[platform]?.find(file=>{
    try{
      const st=fs.statSync(file);
      return st.isFile()&&(platform==='win32'||st.uid===0&&!(st.mode&0o022));
    }catch{return false;}
  });
}
function parse(text){
  // Device user IDs can exceed Number.MAX_SAFE_INTEGER.
  return JSON.parse(text,(key,value,context)=>{
    if(['User','UserID','ID'].includes(key)&&typeof value==='number'){
      const id=context?.source??(Number.isSafeInteger(value)?String(value):'');
      if(!/^\d{1,24}$/.test(id))throw Error('identity');
      return id;
    }
    return value;
  });
}
async function query(...args){
  const file=cli();if(!file)throw Error('missing');
  const {stdout}=await execute(file,args,{...options,env:{...process.env,TS_MACOS_CLI:'1'}});
  return parse(stdout);
}
async function download(request,asset,file,signal) {
  const [name,expected]=asset;
  const response=await request(origin+name,{redirect:'follow',credentials:'omit',
    signal:AbortSignal.any([signal,AbortSignal.timeout(180000)])});
  const limit=400*1024*1024;
  if(response.status!==200 || !response.url.startsWith('https://')||Number(response.headers.get('content-length'))>limit) {
    await response.body?.cancel();throw Error('download');
  }
  const hash=createHash('sha256');let total=0;
  await pipeline(response.body,new Transform({transform(chunk,enc,cb){
    total+=chunk.length;
    if(total>limit)return cb(Error('download'));
    hash.update(chunk);cb(null,chunk);
  }}),fs.createWriteStream(file,{flags:'wx',mode:0o600}),{signal});
  if(hash.digest('hex')!==expected)throw Error('integrity');
}
const pause=require('node:timers/promises').setTimeout;
async function install({platform=process.platform,request,shell,signal,progress}) {
  if(!sources[platform]||process.arch!=='x64')throw Error('unsupported');
  const temp=await fs.promises.mkdtemp(path.join(os.tmpdir(),'notchshare-tailscale-'));
  try{
    let verified;
    for(const asset of sources[platform]){
      const file=path.join(temp,path.basename(asset[0]));
      progress('download',asset[0].split('.').pop());
      try{
        await download(request,asset,file,signal);
        verified=file;break;
      }catch(e){
        signal.throwIfAborted();
        if(e.message==='integrity')throw e;
      }
    }
    signal.throwIfAborted();
    progress('install');
    if(verified){
      // Leave all UAC / Installer / package-manager prompts to the OS.
      if(await shell.openPath(verified))throw Error('installer');
    }else if(platform==='win32'){
      const winget=path.win32.join(process.env.LOCALAPPDATA||'','Microsoft','WindowsApps','winget.exe');
      if(!path.win32.isAbsolute(winget)||!fs.existsSync(winget))throw Error('download');
      progress('install','winget');
      try{await execute(winget,['install','--exact','--id','Tailscale.Tailscale','--source','winget',
        '--interactive','--disable-interactivity'],{...options,timeout:240000,signal});}
      catch{throw Error('download');}
    }else throw Error('download');
    for(let i=0;i<150;i++){
      signal.throwIfAborted();
      if(cli(platform))return;
      await pause(2000,null,{signal});
    }
    throw Error('installer');
  }finally{
    // This directory was uniquely created above. Leave a locked installer for OS cleanup.
    await fs.promises.rm(temp,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  }
}
function authURL(line) {
  let raw;
  try{raw=JSON.parse(line).AuthURL;}catch{return;}
  if(typeof raw!=='string'||raw.length>2048)return;
  try{
    const u=new URL(raw);
    if(u.origin==='https://login.tailscale.com'&&!u.username&&!u.password&&
        /^\/(?:a|admin\/machines\/new)\/[A-Za-z0-9_-]+\/?$/.test(u.pathname))return u.href;
  }catch{}
}
async function login({shell,signal,platform=process.platform,launch=spawn}){
  const file=cli(platform);
  if(!file)throw Error('missing');
  if(platform==='darwin')await execute('/usr/bin/open',['-a','Tailscale'],options).catch(()=>{});
  const elevated=platform==='linux'&&fs.existsSync('/usr/bin/pkexec')&&process.getuid?.()!==0;
  const cmd=elevated?'/usr/bin/pkexec':file;
  const args=[...(elevated?[file]:[]),'up','--json','--timeout=120s'];
  await new Promise((resolve,reject)=>{
    const child=launch(cmd,args,{windowsHide:true,stdio:['ignore','pipe','ignore'],timeout:130000,signal,
      env:{...process.env,TS_MACOS_CLI:'1'}});
    let buf='',sent=false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      if(sent||signal.aborted)return;
      buf=(buf+chunk).slice(-16000);
      const match=buf.match(/"AuthURL"\s*:\s*("[^"\r\n]{1,2048}")/);
      const url=match&&authURL('{"AuthURL":'+match[1]+'}');
      if(url){sent=true;void shell.openExternal(url).catch(()=>{child.kill();});}
    });
    child.once('error',()=>reject(Error('login')));
    child.once('exit',code=>code===0?resolve():reject(Error('login')));
  });
}
module.exports={cli,query,parse,download,install,login,sources,external,authURL};
