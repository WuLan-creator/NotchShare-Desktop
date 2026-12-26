'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn,execFile}=require('node:child_process');
const {promisify}=require('node:util');const execute=promisify(execFile);
const {createHash}=require('node:crypto');
// The signed Intel Mac update includes its own statically linked client. Never load a command
// from a user profile, a shell, or a path supplied by a remote peer.
function macConfiguration(root,verify){
  const executable=path.join(root,'sdl-freerdp');
  const checksum=path.join(root,'sha256');
  try{
    for(const file of [root,executable,checksum]){
      const s=fs.lstatSync(file);
      if((file===root?!s.isDirectory():!s.isFile())||s.uid!==process.getuid()||(s.mode&0o022))throw Error();
    }
    fs.accessSync(executable,fs.constants.X_OK);
    if(verify){
      const expected=fs.readFileSync(checksum,'ascii').trim();
      if(!/^[a-f0-9]{64}$/.test(expected)||createHash('sha256').update(fs.readFileSync(executable)).digest('hex')!==expected)throw Error();
    }
    return {kind:'mac',executable};
  }catch{throw new Error('remote_engine_missing');}
}
function configuration(directory){
  if(process.platform==='linux'&&require('./public-channel.cjs').isPublic()){
    const executable='/usr/bin/flatpak',appId='com.freerdp.FreeRDP';
    const base=process.env.XDG_DATA_HOME||path.join(require('node:os').homedir(),'.local','share');
    const binary=fs.lstatSync(executable,{throwIfNoEntry:false});
    if(binary?.isFile()&&binary.uid===0&&!(binary.mode&0o6022)&&path.isAbsolute(base)&&
       fs.existsSync(path.join(base,'flatpak','app',appId,'current','active','metadata'))){
      return {kind:'flatpak',executable,appId,env:{}};
    }
    throw new Error('remote_engine_missing');
  }
  const file=path.join(directory,'engines','freerdp.json');
  if(!fs.existsSync(file))throw new Error('remote_engine_missing');
  const c=JSON.parse(fs.readFileSync(file,'utf8'));
  if(c.kind!=='flatpak'||!path.isAbsolute(c.executable)||!fs.existsSync(c.executable)||c.appId!=='com.freerdp.FreeRDP'||!c.env||Object.keys(c.env).some(k=>!['LD_LIBRARY_PATH','XDG_DATA_HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME'].includes(k))||Object.values(c.env).some(v=>typeof v!=='string'))throw new Error('remote_engine_missing');
  return c;
}
function windowSize(display,platform='linux'){
  // SDL3 on Retina sizes a window in points, then reports its pixel density
  // via the display channel. Applying the backing scale here doubles it.
  const work=display?.workArea,scale=platform==='darwin'?1:display?.scaleFactor;
  if(!work||!Number.isFinite(scale)||scale<=0||!Number.isFinite(work.width)||!Number.isFinite(work.height)||work.width<=0||work.height<=0)return {width:1280,height:720};
  // The installed UOS Flatpak expects physical pixels.
  const even=n=>Math.max(200,Math.min(16384,Math.floor(n/2)*2));
  return {width:even(work.width*scale*.85),height:even(work.height*scale*.85)};
}
function argumentsFor({port,certificate},username,size={width:1280,height:720}){
  if(!Number.isInteger(port)||port<1||port>65535||!/^[a-f0-9]{64}$/.test(certificate)||typeof username!=='string'||/[\r\n\x00]/.test(username))throw new Error('remote_certificate');
  if(!Number.isInteger(size.width)||!Number.isInteger(size.height)||size.width<200||size.height<200||size.width>16384||size.height>16384)throw new Error('remote_engine_failed');
  return ['/v:127.0.0.1:'+port,'/u:'+username,'/from-stdin:force','/cert:fingerprint:sha256:'+certificate,`/size:${size.width}x${size.height}`,'+dynamic-resolution','+disp','+decorations','/gfx:AVC444:on','/network:auto','-multitransport','/log-level:ERROR'];
}
class RdpEngine {
  constructor({directory,onExit,display,spawnProcess=spawn,run=execute,platform=process.platform,trial=false}){
    Object.assign(this,{directory,onExit,display,spawnProcess,run,platform,trial});this.child=null;this.instance='';this.stopping=false;
  }
  configuration(verify=false){
    if(this.platform!=='darwin')return configuration(this.directory);
    if(!this.trial)throw Error('remote_engine_missing');
    return macConfiguration(path.resolve(__dirname,'../trial-rdp'),verify);
  }
  available(){try{this.configuration();return true;}catch{return false;}}
  start(tunnel,credentials){
    if(this.child)throw new Error('remote_busy');const c=this.configuration(true);this.config=c;this.instance='';this.stopping=false;this.failure='';
    const mac=c.kind==='mac';
    const options=argumentsFor(tunnel,credentials.username,windowSize(this.display?.(),this.platform));
    if(mac){
      if(Buffer.byteLength(credentials.password,'utf8')>510)throw Error('remote_credentials_invalid');
      const cert=options.findIndex(option=>option.startsWith('/cert:'));
      options[cert]+= ',deny';
      options.push('/proxy:ignore','/sec:nla','-sdl-connection-dialog','/t:NotchShare · Windows');
    }
    const args=mac?['/args-from:fd:3']:['--user','run','--die-with-parent','--instance-id-fd=3',c.appId,...options];
    this.env={...process.env,...c.env};delete this.env.ELECTRON_RUN_AS_NODE;
    const child=this.spawnProcess(c.executable,args,{env:this.env,stdio:['pipe','pipe','pipe','pipe'],windowsHide:true});this.child=child;
    if(mac){
      child.stdio[3].on('error',()=>{});
      child.stdio[3].end(options.join('\n')+'\n');
    }else child.stdio[3].on('data',b=>{const id=String(b).trim();if(/^\d{1,30}$/.test(id))this.instance=id;});
    // Never retain or forward client output: it may contain account or server details.
    const classify=b=>{const s=String(b);if(/ERRCONNECT_LOGON_FAILURE|STATUS_LOGON_FAILURE|ERRCONNECT_ACCOUNT/.test(s))this.failure='remote_login_failed';else if(/certificate.*(fail|mismatch)|ERRCONNECT_TLS/.test(s))this.failure='remote_certificate';};
    child.stdout.on('data',classify);child.stderr.on('data',classify);child.stdin.on('error',()=>{});
    child.stdin.end(credentials.password+'\n');
    let done=false;const finish=code=>{if(done)return;done=true;this.child=null;this.onExit(this.stopping?'':this.failure||(code===0?'':'remote_engine_failed'));};
    child.once('error',()=>{this.failure='remote_engine_failed';finish(1);});child.once('exit',finish);
  }
  async stop(){
    const child=this.child;if(!child)return;this.stopping=true;
    if(this.config.kind==='mac'){
      if(child.exitCode!==null||child.signalCode!=null)return;
      await new Promise(resolve=>{
        const done=()=>{clearTimeout(timer);resolve();};
        const timer=setTimeout(()=>{if(child.exitCode===null&&child.signalCode==null)child.kill('SIGKILL');done();},1500);
        child.once('exit',done);
        child.kill('SIGTERM');
      });
      return;
    }
    // Only this launch's numeric instance. Flatpak 1.10 kill does not accept --user.
    for(let i=0;i<10&&!this.instance&&child.exitCode===null;i++)await new Promise(r=>setTimeout(r,50));
    if(this.instance){
      await this.run(this.config.executable,['kill',this.instance],{env:this.env,timeout:5000}).catch(()=>{});
      for(let i=0;i<25;i++){const ps=await this.run(this.config.executable,['ps','--columns=instance'],{env:this.env,timeout:2000}).catch(()=>null);if(ps&&!String(ps.stdout).trim().split(/\s+/).includes(this.instance))break;await new Promise(r=>setTimeout(r,100));}
    }
    if(child.exitCode===null)child.kill();
  }
}
module.exports={RdpEngine,argumentsFor,configuration,windowSize};
