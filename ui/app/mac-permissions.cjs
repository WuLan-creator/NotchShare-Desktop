'use strict';
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {promisify}=require('node:util');
const execFile=promisify(require('node:child_process').execFile);

// Keep a stable executable path across versioned application releases. Permissions
// remain a macOS decision. Never copy TCC data or manipulate system policy.
function inputExecutable({root=process.env.NOTCH_INSTALL_ROOT,source=__dirname}={}){
  const file=path.join(source,'notch-input');
  if(!root)return file;
  const release=path.resolve(source,'../..');
  if(!/^[1-9]\d*$/.test(path.basename(release)) ||
    release!==path.resolve(root,'releases',path.basename(release)))return file;
  const runtime=path.join(root,'runtime'),installed=path.join(runtime,'notch-input');
  if(!fs.lstatSync(runtime).isDirectory()||!fs.lstatSync(file).isFile())throw Error('kvm_native_failed');
  const previous=fs.lstatSync(installed,{throwIfNoEntry:false});
  if(previous&&!previous.isFile())throw Error('kvm_native_failed');
  const binary=fs.readFileSync(file);
  if(previous?.size===binary.length&&fs.readFileSync(installed).equals(binary))return installed;
  const stage=path.join(runtime,'.input-'+randomUUID());
  try{
    fs.writeFileSync(stage,binary,{flag:'wx',mode:0o755});
    fs.renameSync(stage,installed);
  }finally{fs.rmSync(stage,{force:true});}
  return installed;
}

const panes=new Map([['accessibility','Accessibility'],['input','ListenEvent'],['screen','ScreenCapture']]);
class MacPermissions{
  constructor({systemPreferences,shell,execute=execFile,executable=inputExecutable,appExecutable=process.execPath}){
    Object.assign(this,{systemPreferences,shell,execute,executable,appExecutable});
    this.state={accessibility:false,input:false,screen:false,error:''};
  }
  async refresh(){
    if(this.busy)return this.busy;
    this.busy=(async()=>{
      try{
        const {stdout}=await this.execute(this.executable(),['permissions'],{timeout:5000,maxBuffer:1024});
        const result=JSON.parse(stdout);
        const screen=this.systemPreferences.getMediaAccessStatus('screen')==='granted';
        this.state={accessibility:result.accessibility===true,input:result.input===true,screen,error:''};
      }catch{this.state={accessibility:false,input:false,screen:false,error:'kvm_native_failed'};}
      return this.state;
    })().finally(()=>{this.busy=null;});
    return this.busy;
  }
  get keyboard(){return this.state.accessibility&&this.state.input;}
  get desktop(){return this.keyboard&&this.state.screen;}
  async open(pane){
    if(pane==='finder'){
      // The renderer supplies no path. Only reveal our running application,
      // never a versioned helper, a file selected by IPC or a development host.
      const posix=path.posix,exe=this.appExecutable;
      const bundle=posix.dirname(posix.dirname(posix.dirname(exe)));
      if(!posix.isAbsolute(exe)||posix.basename(bundle)!=='NotchShare.app'||
         exe!==posix.join(bundle,'Contents/MacOS/NotchShare'))throw Error('invalid_request');
      this.shell.showItemInFolder(bundle);
      return this.state;
    }
    if(!panes.has(pane))throw Error('invalid_request');
    // Only an explicit user click can navigate to a privacy pane. The user
    // selects NotchShare and decides whether to grant it access.
    await this.shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_'+panes.get(pane));
    return this.state;
  }
}
module.exports={MacPermissions,inputExecutable};
