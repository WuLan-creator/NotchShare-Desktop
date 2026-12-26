'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
class Credentials {
  constructor(storage,directory,platform=process.platform){Object.assign(this,{storage,directory,platform});}
  available(){const backend=this.platform==='linux'?this.storage.getSelectedStorageBackend():'os';return this.storage.isEncryptionAvailable()&&!['basic_text','unknown'].includes(backend);}
  file(peer){if(!/^[a-f0-9]{64}$/.test(peer))throw new Error('peer_missing');return path.join(this.directory,'rdp-'+peer+'.encrypted');}
  read(peer){const file=this.file(peer);if(!fs.existsSync(file))return null;if(!this.available())throw new Error('key_store_unavailable');try{return validate(JSON.parse(this.storage.decryptString(fs.readFileSync(file))));}catch{throw new Error('remote_credentials_locked');}}
  save(peer,value){if(!this.available())throw new Error('key_store_unavailable');const file=this.file(peer),temp=file+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';try{fs.writeFileSync(temp,this.storage.encryptString(JSON.stringify(validate(value))),{flag:'wx',mode:0o600});fs.renameSync(temp,file);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}}
  forget(peer){const file=this.file(peer);if(fs.existsSync(file))fs.unlinkSync(file);}
}
function validate(value){if(!value||typeof value.username!=='string'||typeof value.password!=='string'||!value.username.trim()||!value.password||value.username.length>256||value.password.length>1024||/[\x00-\x1f\x7f]/.test(value.username+value.password))throw new Error('remote_credentials_invalid');return {username:value.username.trim(),password:value.password};}
module.exports={Credentials,validate};
