'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {ProfileRecovery}=require('../ui/app/profile-recovery.cjs');
function fixture(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'notch-recovery-')),directory=path.join(root,'profile');
  fs.mkdirSync(directory);
  const key=crypto.randomBytes(32);
  const storage={
    isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=> 'gnome_libsecret',
    encryptString:value=>{const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,cipher.update(value),cipher.final(),cipher.getAuthTag()]);},
    decryptString:value=>{const cipher=crypto.createDecipheriv('aes-256-gcm',key,value.subarray(0,12));cipher.setAuthTag(value.subarray(-16));return Buffer.concat([cipher.update(value.subarray(12,-16)),cipher.final()]).toString();}
  };
  const state={peers:{paired:{id:'paired'}},history:[]};
  fs.writeFileSync(path.join(directory,'identity.encrypted'),storage.encryptString('synthetic-device-key'));
  fs.writeFileSync(path.join(directory,'state.json'),JSON.stringify(state));
  fs.writeFileSync(path.join(directory,'remote-grants.json'),'["paired"]');
  const create=()=>new ProfileRecovery({directory,installRoot:root,storage});
  return {root,directory,storage,create,close:()=>fs.rmSync(root,{recursive:true,force:true})};
}
test('missing profile restores the same encrypted identity, pairing and remote authorization',()=>{
  const f=fixture();
  try{
    const before=fs.readFileSync(path.join(f.directory,'identity.encrypted'));
    fs.mkdirSync(path.join(f.directory,'engines'));
    fs.writeFileSync(path.join(f.directory,'engines/freerdp.json'),'{"synthetic":true}');
    const credential='rdp-'+'a'.repeat(64)+'.encrypted';
    fs.writeFileSync(path.join(f.directory,credential),f.storage.encryptString('synthetic-account'));
    const r=f.create();r.save();assert.equal(r.error,'');
    assert(!fs.readFileSync(r.file,'utf8').includes('paired'));
    fs.rmSync(f.directory,{recursive:true});fs.mkdirSync(f.directory);
    assert(f.create().restore().includes('state.json'));
    assert.deepEqual(fs.readFileSync(path.join(f.directory,'identity.encrypted')),before);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.directory,'state.json'))).peers.paired.id,'paired');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.directory,'remote-grants.json'))),['paired']);
    assert.equal(f.storage.decryptString(fs.readFileSync(path.join(f.directory,credential))),'synthetic-account');
    assert(fs.existsSync(path.join(f.directory,'engines/freerdp.json')));
  }finally{f.close();}
});
test('revoked authorization remains revoked after restore and a different identity is never mixed',()=>{
  const f=fixture();
  try{
    const r=f.create();r.save();
    fs.writeFileSync(path.join(f.directory,'remote-grants.json'),'[]');r.save();
    fs.unlinkSync(path.join(f.directory,'remote-grants.json'));f.create().restore();
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.directory,'remote-grants.json'))),[]);
    const replacement=f.storage.encryptString('different-key');
    fs.writeFileSync(path.join(f.directory,'identity.encrypted'),replacement);
    fs.unlinkSync(path.join(f.directory,'state.json'));
    assert.deepEqual(f.create().restore(),[]);
    assert.equal(fs.existsSync(path.join(f.directory,'state.json')),false);
    assert.deepEqual(fs.readFileSync(path.join(f.directory,'identity.encrypted')),replacement);
  }finally{f.close();}
});
test('locked key store and corrupt recovery cannot silently create a replacement identity',()=>{
  const f=fixture();
  try{
    const r=f.create();r.save();fs.rmSync(f.directory,{recursive:true});fs.mkdirSync(f.directory);
    f.storage.isEncryptionAvailable=()=>false;
    assert.throws(()=>f.create().restore(),/key_store_unavailable/);
    f.storage.isEncryptionAvailable=()=>true;
    fs.writeFileSync(r.file,'{"schema":1,"encrypted":"broken"}');
    assert.throws(()=>f.create().restore(),/profile_recovery_failed/);
    assert.equal(fs.existsSync(path.join(f.directory,'identity.encrypted')),false);
  }finally{f.close();}
});

function serverFixture(f){
  const dir=path.join(f.directory,'modules','server-ops');
  fs.mkdirSync(dir,{recursive:true});
  const id='a'.repeat(64),file=path.join(dir,'servers.json'),pins=path.join(dir,'recovery-pins.json');
  const raw=JSON.stringify({[id]:{id,name:'private-fixture',addr:{id,addrs:[]},allowed:true}});
  fs.writeFileSync(file,raw);fs.writeFileSync(pins,JSON.stringify([id]));
  return {dir,id,file,pins,raw};
}
test('encrypted local backup survives polling a missing server registry and restores its exact bytes',()=>{
  const f=fixture();try{
    const s=serverFixture(f),r=f.create();r.save();assert.equal(r.error,'');
    const original=fs.readFileSync(r.file,'utf8');
    assert(!original.includes('private-fixture'));assert(!original.includes(s.id));
    fs.unlinkSync(s.file);
    fs.writeFileSync(path.join(f.directory,'sharing-settings.json'),'{}');r.save();
    assert.equal(r.error,'');assert.notEqual(fs.readFileSync(r.file,'utf8'),original);
    assert.deepEqual(f.create().restore(),['modules/server-ops/servers.json']);
    assert.equal(fs.readFileSync(s.file,'utf8'),s.raw);
    fs.writeFileSync(s.file,'{}');assert.deepEqual(f.create().restore(),[]);
    assert.equal(fs.readFileSync(s.file,'utf8'),'{}');
  }finally{f.close();}
});
test('an older encrypted backup cannot undo a revoke, even before the next backup poll',()=>{
  const f=fixture();try{
    const s=serverFixture(f),r=f.create();r.save();assert.equal(r.error,'');
    fs.writeFileSync(s.pins,'[]');fs.unlinkSync(s.file);
    assert.deepEqual(f.create().restore(),[]);assert(!fs.existsSync(s.file));
    fs.unlinkSync(s.pins);assert.deepEqual(f.create().restore(),[]);
    fs.writeFileSync(s.pins,'broken');assert.deepEqual(f.create().restore(),[]);
    assert(!fs.existsSync(s.file));
  }finally{f.close();}
});
test('server recovery requires the original existing local identity',()=>{
  const f=fixture();try{
    const s=serverFixture(f),r=f.create();r.save();assert.equal(r.error,'');fs.unlinkSync(s.file);
    const owner=path.join(f.directory,'identity.encrypted');
    fs.writeFileSync(owner,f.storage.encryptString('other'));assert.deepEqual(f.create().restore(),[]);
    fs.unlinkSync(owner);assert(f.create().restore().includes('identity.encrypted'));
    assert(!fs.existsSync(s.file));
  }finally{f.close();}
});
test('a legacy snapshot and an inconsistent server address never supply a pairing',()=>{
  const f=fixture();try{
    const r=f.create();r.save();const s=serverFixture(f);fs.unlinkSync(s.file);
    assert.deepEqual(f.create().restore(),[]);
    const rows=JSON.parse(s.raw);rows[s.id].addr.id='b'.repeat(64);
    fs.writeFileSync(s.file,JSON.stringify(rows));r.save();assert.equal(r.error,'');
    fs.unlinkSync(s.file);assert.deepEqual(f.create().restore(),[]);
  }finally{f.close();}
});
test('recovery never follows a redirected module directory into another profile',()=>{
  const f=fixture();try{
    const s=serverFixture(f),r=f.create();r.save();assert.equal(r.error,'');
    const other=path.join(f.root,'other-module');
    fs.renameSync(s.dir,other);fs.unlinkSync(path.join(other,'servers.json'));
    fs.symlinkSync(other,s.dir,process.platform==='win32'?'junction':'dir');
    assert.deepEqual(f.create().restore(),[]);
    assert(!fs.existsSync(path.join(other,'servers.json')));
  }finally{f.close();}
});
