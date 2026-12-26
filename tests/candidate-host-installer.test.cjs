'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {HostInstaller,verify,bootstrap}=require('../ui/app/host-installer.cjs');
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ns-host-')),key=crypto.generateKeyPairSync('ed25519');
 fs.writeFileSync(path.join(root,'release-public.pem'),key.publicKey.export({type:'spki',format:'pem'}));
 const files={};for(const name of ['Install-Host.ps1','LICENSE','NotchHostService.exe','THIRD_PARTY_LICENSES.txt','THIRD_PARTY_NOTICES.md','host-network.exe','rdp-host.ps1']){const bytes=Buffer.from('owned-test-'+name);fs.writeFileSync(path.join(root,name),bytes);files[name]={size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};}
 const manifest={schema:1,role:'hostd',protocol:1,version:1,platform:'win32-x64',files};
 const save=m=>{const bytes=Buffer.from(JSON.stringify(m));fs.writeFileSync(path.join(root,'manifest.json'),JSON.stringify({payload:bytes.toString('base64'),signature:crypto.sign(null,bytes,key.privateKey).toString('base64')}));};save(manifest);
 return {root,key,manifest,save,cleanup:()=>fs.rmSync(root,{recursive:true})};
}
test('host bundle verifies signature and fixed filenames before any privileged installation',()=>{
 const f=fixture();try{assert.equal(verify(f.root,f.key.publicKey).manifest.version,1);fs.appendFileSync(path.join(f.root,'host-network.exe'),'tampered');assert.throws(()=>verify(f.root,f.key.publicKey),/host_bundle_invalid/);}finally{f.cleanup();}
});
test('signed metadata cannot add a path or use an application bundle as a service bundle',()=>{
 const f=fixture();try{f.save({...f.manifest,files:{...f.manifest.files,'../other.exe':{size:1,sha256:'a'.repeat(64)}}});assert.throws(()=>verify(f.root,f.key.publicKey),/host_bundle_invalid/);f.save({...f.manifest,role:'app'});assert.throws(()=>verify(f.root,f.key.publicKey),/host_bundle_invalid/);}finally{f.cleanup();}
});
test('admin bootstrap stages a hash-checked fixed script and preserves literal account/path quotes',()=>{
 const f=fixture();try{const checked=verify(f.root,f.key.publicKey),script=bootstrap("C:\\User's Folder\\host",checked,{sid:'S-1-5-21-1-2-3-1001',name:"domain\\O'Name"},'Install',false);assert(script.includes("C:\\User''s Folder"));assert(script.includes("O''Name"));assert(script.indexOf('Copy-Item')<script.indexOf('Get-FileHash'));assert(script.indexOf('Get-FileHash')<script.indexOf('& $script'));assert(!script.includes('Set-ExecutionPolicy'));assert.throws(()=>bootstrap(f.root,checked,{sid:'x',name:'x'},'Install;shutdown',false),/host_install_failed/);}finally{f.cleanup();}
});
test('host installation waits on native elevation and never uses a user password',async()=>{
 const f=fixture(),calls=[];try{const installer=new HostInstaller({installRoot:f.root,bundle:f.root,run:async(exe,args,options)=>{calls.push({exe,args,options});return {stdout:calls.length===1?JSON.stringify({sid:'S-1-5-21-1-2-3-1001',name:'domain\\user'}):'0\n'};}});assert.equal(await installer.apply(),true);assert.equal(calls.length,2);const command=Buffer.from(calls[1].args.at(-1),'base64').toString('utf16le');assert(command.includes('-Verb RunAs'));assert(command.includes('-WindowStyle Hidden'));assert(!command.includes('password'));assert.equal(calls[1].options.windowsHide,true);}finally{f.cleanup();}
});
