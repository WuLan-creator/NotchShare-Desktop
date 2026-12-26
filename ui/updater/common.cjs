'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const MAX_ARCHIVE=64*1024*1024,MAX_UNPACKED=128*1024*1024;
function fail(code){throw new Error(code);}
function atomic(file,value){const temp=file+'.'+crypto.randomBytes(6).toString('hex')+'.tmp';fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600,flag:'wx'});fs.renameSync(temp,file);}
function verify(envelope,publicKey,target){
  if(!envelope||typeof envelope.payload!=='string'||envelope.payload.length>32768||typeof envelope.signature!=='string')fail('update_invalid_manifest');
  const data=Buffer.from(envelope.payload,'base64'),signature=Buffer.from(envelope.signature,'base64');
  if(signature.length!==64||!crypto.verify(null,data,publicKey,signature))fail('update_bad_signature');
  let manifest;try{manifest=JSON.parse(data.toString('utf8'));}catch{fail('update_invalid_manifest');}
  if(!Number.isSafeInteger(manifest.version)||manifest.version<=target.current)fail('update_old_version');
  const asset=manifest.targets?.[`${target.platform}-${target.arch}`];
  if(!asset||asset.platform!==target.platform||asset.arch!==target.arch)fail('update_wrong_target');
  if(asset.ipc!==1||asset.runtime!==target.runtime)fail('update_incompatible');
  if(!/^[a-f0-9]{64}$/.test(asset.sha256)||!Number.isSafeInteger(asset.size)||asset.size<1||asset.size>MAX_ARCHIVE)fail('update_invalid_manifest');
  return {manifest,asset};
}
function verifyFile(file,asset){const data=fs.readFileSync(file);if(data.length!==asset.size||crypto.createHash('sha256').update(data).digest('hex')!==asset.sha256)fail('update_hash_mismatch');}
function tarNumber(b){const s=b.toString('ascii').replace(/\0.*$/s,'').trim();if(s&&!/^[0-7]+$/.test(s))fail('update_bad_archive');return s?parseInt(s,8):0;}
function extract(file,destination){
  if(fs.statSync(file).size>MAX_ARCHIVE)fail('update_bad_archive');
  const tar=zlib.gunzipSync(fs.readFileSync(file),{maxOutputLength:MAX_UNPACKED});
  if(fs.existsSync(destination))fail('update_version_exists');
  fs.mkdirSync(destination,{recursive:true,mode:0o700});const root=path.resolve(destination);let offset=0,count=0;
  while(offset+512<=tar.length){
    const header=tar.subarray(offset,offset+512);if(header.every(v=>v===0))break;
    const checksum=tarNumber(header.subarray(148,156));let actual=0;for(let i=0;i<512;i++)actual+=i>=148&&i<156?32:header[i];if(checksum!==actual)fail('update_bad_archive');
    const str=(a,b)=>header.subarray(a,b).toString('utf8').replace(/\0.*$/s,'');
    const prefix=str(345,500),short=str(0,100),name=(prefix?prefix+'/':'')+short,type=header[156];
    const parts=name.replace(/\/$/,'').split('/');
    if(!name||name.includes('\\')||name.includes(':')||name.startsWith('/')||parts.some(p=>!p||p==='.'||p==='..'||/[\x00-\x1f]/.test(p)||/[. ]$/.test(p)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)))fail('update_unsafe_path');
    if(type!==0&&type!==48&&type!==53)fail('update_unsafe_entry');
    const size=tarNumber(header.subarray(124,136));if(size>MAX_UNPACKED||++count>4096)fail('update_bad_archive');
    const dest=path.resolve(root,...parts);if(!dest.startsWith(root+path.sep))fail('update_unsafe_path');
    offset+=512;if(offset+size>tar.length)fail('update_bad_archive');
    if(type===53){if(size!==0)fail('update_bad_archive');fs.mkdirSync(dest,{recursive:true,mode:0o700});}
    else{fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});fs.writeFileSync(dest,tar.subarray(offset,offset+size),{flag:'wx',mode:tarNumber(header.subarray(100,108))&0o111?0o755:0o644});}
    offset+=Math.ceil(size/512)*512;
  }
  const required=['ui/app/candidate.cjs','out/candidate/index.html',`target/release/notchd${process.platform==='win32'?'.exe':''}`];
  if(required.some(file=>!fs.statSync(path.join(root,file),{throwIfNoEntry:false})?.isFile()))fail('update_incomplete_package');
  return root;
}
module.exports={atomic,verify,verifyFile,extract};
