'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {atomic}=require('../updater/common.cjs');
const files=['identity.encrypted','state.json','remote-grants.json','host-bindings.json','sharing-settings.json','engines/freerdp.json'];
const credential=name=>/^rdp-[a-f0-9]{64}\.encrypted$/.test(name);
const limit=8*1024*1024;
const registry='modules/server-ops/servers.json';
// Rust writes the intended pins before every trust change. This witness is
// deliberately never backed up or restored; losing it requires pairing again.
function localServerPins(directory){
  const modules=path.join(directory,'modules'),dir=path.join(modules,'server-ops');
  for(const p of [directory,modules,dir]){
    const stat=fs.lstatSync(p,{throwIfNoEntry:false});
    if(!stat?.isDirectory()||stat.isSymbolicLink())return;
  }
  const file=path.join(dir,'recovery-pins.json'),stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!stat?.isFile()||stat.size>4096)return;
  let pins;try{pins=JSON.parse(fs.readFileSync(file,'utf8'));}catch{return;}
  if(Array.isArray(pins)&&pins.length<=16&&pins.every(id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id)))return pins;
}
function matchingRegistry(encoded,pins){
  if(!pins||typeof encoded!=='string'||encoded.length>256*1024)return false;
  const bytes=Buffer.from(encoded,'base64');
  if(bytes.toString('base64')!==encoded)return false;
  let rows;try{rows=JSON.parse(bytes.toString('utf8'));}catch{return false;}
  if(!rows||typeof rows!=='object'||Array.isArray(rows))return false;
  const entries=Object.entries(rows);
  if(entries.length>16||entries.some(([id,s])=>!/^[a-f0-9]{64}$/.test(id)||s?.id!==id||s.addr?.id!==id||typeof s.allowed!=='boolean'||typeof s.name!=='string'||Buffer.byteLength(s.name)>128))return false;
  const allowed=entries.filter(([,s])=>s.allowed).map(([id])=>id).sort();
  return allowed.length===pins.length&&allowed.every((id,i)=>id===pins[i]);
}
function restoreServer(directory,encoded){
  const dest=path.join(directory,registry);
  if(fs.lstatSync(dest,{throwIfNoEntry:false}))return false;
  const temp=dest+'.recovery-'+crypto.randomBytes(8).toString('hex')+'.tmp';
  const fd=fs.openSync(temp,'wx',0o600);
  try{
    try{fs.writeFileSync(fd,Buffer.from(encoded,'base64'));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    // Publish atomically only if another process has not created a registry.
    try{fs.linkSync(temp,dest);return true;}
    catch(e){if(e.code!=='EEXIST')throw e;return false;}
  }finally{fs.unlinkSync(temp);}
}
class ProfileRecovery {
  constructor({directory,installRoot,storage}){
    Object.assign(this,{directory,storage});this.error='';this.digest='';this.serverCopy=null;
    this.file=installRoot?path.join(installRoot,'profile-recovery.encrypted.json'):'';
  }
  available(){
    const backend=process.platform==='linux'?this.storage.getSelectedStorageBackend():'os';
    return this.storage.isEncryptionAvailable()&&!['basic_text','unknown'].includes(backend);
  }
  restore(){
    if(!this.file||!fs.existsSync(this.file))return [];
    if(!this.available())throw Error('key_store_unavailable');
    try{
      const stat=fs.lstatSync(this.file);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size>limit)throw Error();
      const saved=JSON.parse(fs.readFileSync(this.file,'utf8'));
      if(saved.schema!==1||typeof saved.encrypted!=='string')throw Error();
      const snapshot=JSON.parse(this.storage.decryptString(Buffer.from(saved.encrypted,'base64')));
      if(snapshot.schema!==1||!snapshot.files||!snapshot.files['identity.encrypted']||!snapshot.files['state.json'])throw Error();
      const entries=Object.entries(snapshot.files);
      if(entries.some(([name,value])=>(!files.includes(name)&&!credential(name))||typeof value!=='string'||Buffer.from(value,'base64').toString('base64')!==value))throw Error();
      const identity=path.join(this.directory,'identity.encrypted');
      const hadIdentity=fs.existsSync(identity);
      if(hadIdentity&&!fs.readFileSync(identity).equals(Buffer.from(snapshot.files['identity.encrypted'],'base64')))return [];
      fs.mkdirSync(this.directory,{recursive:true,mode:0o700});
      const restored=[];
      for(const [name,value] of entries){
        const dest=path.join(this.directory,name);
        if(fs.existsSync(dest))continue;
        fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
        const temp=dest+'.recovery-'+crypto.randomBytes(8).toString('hex')+'.tmp';
        try{fs.writeFileSync(temp,Buffer.from(value,'base64'),{mode:0o600,flag:'wx'});fs.renameSync(temp,dest);}
        finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
        restored.push(name);
      }
      if(hadIdentity&&snapshot.serverOps&&fs.lstatSync(identity).isFile()){
        try{
          if(matchingRegistry(snapshot.serverOps,localServerPins(this.directory))){
            this.serverCopy={owner:snapshot.files['identity.encrypted'],value:snapshot.serverOps};
            if(restoreServer(this.directory,snapshot.serverOps))restored.push(registry);
          }
        }catch{this.error='profile_recovery_failed';}
      }
      return restored;
    }catch{throw Error('profile_recovery_failed');}
  }
  save(){
    if(!this.file)return;
    try{
      if(!this.available())throw Error();
      const saved={};
      const names=[...files,...fs.readdirSync(this.directory).filter(credential)];
      for(const name of names){
        const file=path.join(this.directory,name);
        if(!fs.existsSync(file))continue;
        const stat=fs.lstatSync(file);
        if(!stat.isFile()||stat.isSymbolicLink()||stat.size>limit/2)throw Error();
        saved[name]=fs.readFileSync(file).toString('base64');
      }
      if(!saved['identity.encrypted']||!saved['state.json'])return;
      const owner=saved['identity.encrypted'];
      const pins=localServerPins(this.directory),dest=path.join(this.directory,registry);
      let serverOps;
      if(pins){
        const stat=fs.lstatSync(dest,{throwIfNoEntry:false});
        // Polling an accidentally missing file must not erase its last good copy.
        const value=stat?.isFile()&&stat.size<=192*1024?fs.readFileSync(dest).toString('base64'):
          !stat&&this.serverCopy?.owner===owner?this.serverCopy.value:undefined;
        if(matchingRegistry(value,pins))serverOps=value;
      }
      this.serverCopy=serverOps?{owner,value:serverOps}:null;
      // Optional top-level field: older clients can still read their original files.
      const raw=JSON.stringify({schema:1,files:saved,serverOps});
      if(Buffer.byteLength(raw)>limit/2)throw Error();
      const digest=crypto.createHash('sha256').update(raw).digest('hex');
      if(digest===this.digest)return;
      atomic(this.file,{schema:1,encrypted:this.storage.encryptString(raw).toString('base64')});
      fs.chmodSync(this.file,0o600);this.digest=digest;this.error='';
    }catch{this.error='profile_recovery_failed';}
  }
}
module.exports={ProfileRecovery};
