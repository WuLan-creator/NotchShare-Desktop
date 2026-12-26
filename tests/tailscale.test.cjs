'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {once}=require('node:events');
const {setTimeout:pause}=require('node:timers/promises');
const setup=require('../ui/app/tailscale-setup.cjs');
const {Link,network,verify,scopedTicket}=require('../ui/app/tailscale-link.cjs');
const {Tailscale}=require('../ui/app/tailscale.cjs');
const {startCore}=require('../ui/app/core-client.cjs');
const peer=(ID,ip='100.83.0.2')=>({ID,UserID:'123',TailscaleIPs:[ip],Online:true});
const status=()=>({BackendState:'Running',TUN:true,Self:peer('mine','100.83.0.1'),CurrentTailnet:{StableID:'tailnet1'},
  Peer:{a:peer('user2'),b:{...peer('other','100.83.0.3'),UserID:'456'},c:{...peer('tags','100.83.0.4'),Tags:['tag:srv']},
    d:peer('wan','192.0.2.57'),e:{...peer('expired','100.83.0.5'),Expired:true},f:{...peer('down','100.83.0.6'),Online:false}}});
test('same account only, no tag, expiry, other user, or non-Tailscale address',async()=>{
  const map=network(status());
  assert.deepEqual(network({...status(),Self:{...status().Self,Online:false}}).self,map.self);
  assert.deepEqual([...map.peers.keys()],['100.83.0.2']);
  assert.throws(()=>network({...status(),TUN:false}));
  const info={Node:{User:'123',StableID:'user2',StableTailnetID:'tailnet1',Addresses:['100.83.0.2/32'],MachineAuthorized:true},UserProfile:{ID:'123'}};
  const remote=map.peers.get('100.83.0.2');
  await verify(async(...args)=>{assert.deepEqual(args,['whois','--json','100.83.0.2:7845']);return info},map,remote,7845);
  for(const patch of [{MachineAuthorized:false},{User:'888'},{StableID:'bad'},{Tags:['device']},{Addresses:['100.83.0.1/32']},{StableTailnetID:'other'}])
    await assert.rejects(verify(async()=>({...info,Node:{...info.Node,...patch}}),map,remote),/unverified/);
  assert.equal(setup.parse('{"UserID":10000000000000003}').UserID,'10000000000000003');
});
test('a verified peer cannot supply a LAN target or a third-party relay',()=>{
  const id='f'.repeat(64);
  const ticket=JSON.stringify({version:1,nonce:'e'.repeat(32),name:'My machine',expires:1234567,
    addr:{id,addrs:[{Ip:'100.83.0.2:57001'},{Ip:'10.0.0.1:3389'},{Relay:'https://example.org'}]}});
  assert.deepEqual(JSON.parse(scopedTicket(ticket,'100.83.0.2',id)).addr.addrs,[{Ip:'100.83.0.2:57001'}]);
  assert.throws(()=>scopedTicket(ticket,'100.83.0.3',id));
  assert.throws(()=>scopedTicket(ticket,'100.83.0.2','e'.repeat(64)));
});
test('only official login pages open and a changed installer is rejected',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'notchshare-setup-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  for(const url of ['https://login.tailscale.com.example.org/a/abc','http://login.tailscale.com/a/abc','file:///test','https://login.tailscale.com@evil.invalid/a/abc'])
    assert.equal(setup.authURL(JSON.stringify({AuthURL:url})),undefined);
  assert.equal(setup.authURL('{"AuthURL":"https://login.tailscale.com/a/abc"}'),'https://login.tailscale.com/a/abc');
  const request=async url=>{const r=new Response('unexpected');Object.defineProperty(r,'url',{value:url});return r};
  await assert.rejects(setup.download(request,setup.sources.win32[0],path.join(dir,'test'),new AbortController().signal),/integrity/);
});
test('disabled by default, revoked peers stay blocked and account change does not auto-enable',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'notchshare-bind-'));
  const cfg={directory,core:{persistent:true},changed(){},locked:()=>false,driver:{cli:()=>true,query:async()=>status()}};
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const host=new Tailscale(cfg);host.start();assert.equal(host.timer,undefined);
  host.write({enabled:true,owner:'old'});host.pin('ok1','a'.repeat(64));
  assert.equal(host.allowed('ok1','b'.repeat(64)),false);
  host.forget('a'.repeat(64));host.stop();
  const next=new Tailscale(cfg);
  try{assert.equal(next.allowed('ok1','a'.repeat(64)),false);await next.update(false);assert.equal(next.error,'changed');}
  finally{next.stop()}
});
test('two real isolated cores exchange an invitation and confirm the same QUIC session',
  {skip:!process.env.NOTCH_TEST_CORE,timeout:40000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'notchshare-auth-'));
  const cores=[],links=[];
  t.after(async()=>{
    for(const l of links)l.close();
    await Promise.all(cores.map(c=>{const exit=once(c.child,'exit');c.child.kill();return exit;}));
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});
  });
  const safeStorage={isEncryptionAvailable:()=>false,getSelectedStorageBackend:()=> 'basic_text'};
  for(const name of ['left','right']){
    const core=await startCore({directory:path.join(dir,name),executable:process.env.NOTCH_TEST_CORE,name,safeStorage,loopback:true});
    cores.push(core);
  }
  const server=net.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
  const port=server.address().port;server.close();await once(server,'close');
  const nodes=['node-A','node-B'].map(id=>({id,ip:'127.0.0.1'}));
  const pins=new Map();
  // Only Tailscale device attestation is substituted. Real sockets stay on loopback.
  for(const i of [0,1]){
    const link=new Link({core:cores[i],enabled:()=>true,allowed:()=>true,pin:(id,key)=>pins.set(id,key),authorize:async()=>{},listenPort:port});
    links.push(link);
    const map={self:nodes[i],peers:new Map([['127.0.0.1',nodes[1-i]]]),user:'123',tailnet:'test'};
    if(i)await link.bind(map);
    else link.map=map;
  }
  await links[0].scan();
  for(let i=0;i<40&&pins.size<2;i++)await pause(100);
  assert.equal(pins.size,2);
  for(let i=0;i<2;i++){
    const s=await cores[i].call('status');
    assert.equal(s.peers[0]?.id,pins.get(nodes[1-i].id));assert.equal(s.pairs.length,0);
  }
});
