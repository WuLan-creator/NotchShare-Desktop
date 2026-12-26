'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),net=require('node:net'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {rpc,identity}=require('../ui/app/core-client.cjs');
const {coreExecutable}=require('../ui/app/core-executable.cjs');
const {installedCore,fixtureCore}=require('../tools/candidate/qa-core.cjs');

test('desktop smoke tests fail closed for an unknown path, stale runtime, or unconfirmed Mac network access',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ns-installed-qa-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const folder=path.join(root,'releases','12','target','release');
  fs.mkdirSync(folder,{recursive:true});
  fs.mkdirSync(path.join(root,'runtime'));
  const current=path.join(root,'current.json');
  fs.writeFileSync(current,JSON.stringify({version:12}));
  for(const platform of ['win32','darwin']){
    const name=platform==='win32'?'notchd.exe':'notchd';
    const file=path.join(root,'runtime',name);
    fs.writeFileSync(path.join(folder,name),'installed');
    fs.writeFileSync(file,'stale');
    assert.throws(()=>installedCore(platform,root,()=>true),/runtime_unavailable/);
    fs.writeFileSync(file,'installed');
    if(platform==='darwin')assert.throws(()=>installedCore(platform,root,()=>false),/core_network_permission/);
    assert.equal(installedCore(platform,root,path=>path===file),file);
    const requested=path.join(root,'requested-'+name);
    fs.writeFileSync(requested,'different');
    assert.throws(()=>fixtureCore(requested,platform,()=>file),/desktop_test_build_mismatch/);
    fs.writeFileSync(requested,'installed');
    assert.equal(fixtureCore(requested,platform,()=>file),file);
  }
  assert.equal(installedCore('linux',root),path.join(folder,'notchd'));
  fs.writeFileSync(current,JSON.stringify({version:'../12'}));
  assert.throws(()=>installedCore('win32',root),/invalid_installed_version/);
});

test('Windows upgrades and rollback use the same core executable path and retain release originals',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ns-core-path-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'runtime'));
  const fixture=(version,content)=>{
    const release=path.join(root,'releases',version);
    const folder=path.join(release,'target','release');
    fs.mkdirSync(folder,{recursive:true});
    const source=path.join(folder,'notchd.exe');
    fs.writeFileSync(source,content);
    return {release,source};
  };
  const previous=fixture('95','one'),next=fixture('96','two');
  const options={platform:'win32',root,override:''};
  const stable=coreExecutable(previous.release,options);
  assert.equal(stable,path.join(root,'runtime','notchd.exe'));
  assert.equal(coreExecutable(next.release,options),stable);
  assert.equal(fs.readFileSync(stable,'utf8'),'two');
  assert.equal(coreExecutable(previous.release,options),stable);
  assert.equal(fs.readFileSync(stable,'utf8'),'one');
  assert.equal(fs.readFileSync(next.source,'utf8'),'two');
  assert.equal(coreExecutable(next.release,{...options,loopback:true}),next.source);
});
test('IPC client handles fragmented frames and does not mistake an error for success',async()=>{
  const file=process.platform==='win32'?`\\\\.\\pipe\\notchshare-test-${crypto.randomUUID()}`:path.join(os.tmpdir(),`ns-${crypto.randomUUID()}.sock`);
  const server=net.createServer(socket=>{socket.once('data',()=>{const payload=Buffer.from(JSON.stringify({ok:false,error:'not_authorized'}));const header=Buffer.alloc(4);header.writeUInt32BE(payload.length);socket.write(header.subarray(0,2));setTimeout(()=>socket.end(Buffer.concat([header.subarray(2),payload])),5);});});
  await new Promise(resolve=>server.listen(file,resolve));
  try{await assert.rejects(rpc(file,'not-a-real-secret','status'),/not_authorized/);}finally{await new Promise(resolve=>server.close(resolve));}
});
test('identity encryption failure does not leave a plaintext key on disk',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ns-identity-'));
  try{const store={getSelectedStorageBackend:()=> 'basic_text',isEncryptionAvailable:()=>false};const result=identity(store,dir);assert.equal(result.persistent,false);assert.equal(result.key.length,32);assert.deepEqual(fs.readdirSync(dir),[]);}finally{fs.rmSync(dir,{recursive:true});}
});

test('Mac prefers a fixed executable for releases, never a development copy',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ns-mac-core-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'runtime'));
  const release=path.join(root,'releases','97'),folder=path.join(release,'target','release');
  fs.mkdirSync(folder,{recursive:true});
  const source=path.join(folder,'notchd');
  fs.writeFileSync(source,'test-core',{mode:0o755});
  const options={platform:'darwin',root,override:''};
  assert.equal(coreExecutable(release,{...options,loopback:true}),source);
  const stable=coreExecutable(release,options);
  assert.equal(stable,path.join(root,'runtime','notchd'));
  assert.equal(fs.readFileSync(stable,'utf8'),'test-core');
  if(process.platform!=='win32')fs.accessSync(stable,fs.constants.X_OK);
});

test('a background Mac upgrade checks existing permissions without changing firewall rules',t=>{
  const {macNetworkAllowed}=require('../ui/app/core-executable.cjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ns-mac-policy-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const release=path.join(root,'releases','98'),source=path.join(release,'target','release');
  fs.mkdirSync(source,{recursive:true});fs.mkdirSync(path.join(root,'runtime'));
  const stable=path.join(root,'runtime','notchd');
  fs.writeFileSync(stable,'trusted-previous');
  fs.writeFileSync(path.join(source,'notchd'),'patched');
  const calls=[];
  const probe=permission=>file=>macNetworkAllowed(file,(cmd,args)=>{
    assert.equal(cmd,'/usr/libexec/ApplicationFirewall/socketfilterfw');
    calls.push(args[0]);
    if(args[0]==='--getglobalstate')return {status:0,stdout:'Firewall is enabled. (State = 1) '};
    assert.deepEqual(args,['--getappblocked',stable]);
    return {status:0,stdout:'Incoming connection to '+file+' is '+permission+' '};
  });
  const options={root,platform:'darwin',upgrading:true,override:''};
  for(const allowed of [probe('blocked'),()=>{throw Error('offline');}]){
    assert.throws(()=>coreExecutable(release,{...options,allowed}),/core_network_permission/);
    assert.equal(fs.readFileSync(stable,'utf8'),'trusted-previous');
    assert.deepEqual(fs.readdirSync(path.dirname(stable)),['notchd']);
  }
  assert.equal(coreExecutable(release,{...options,allowed:probe('permitted')}),stable);
  assert.equal(fs.readFileSync(stable,'utf8'),'patched');
  assert.equal(coreExecutable(release,{...options,allowed:()=>{throw Error('unnecessary');}}),stable);
  assert.deepEqual(calls,['--getglobalstate','--getappblocked','--getglobalstate','--getappblocked']);
  assert.equal(macNetworkAllowed(stable,()=>({status:1,stdout:''})),false);
  assert.equal(macNetworkAllowed(stable,()=>({status:0,stdout:'Firewall is disabled. (State = 0)'})),true);
});
