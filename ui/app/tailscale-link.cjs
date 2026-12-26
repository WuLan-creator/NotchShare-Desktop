'use strict';
// The control socket is reachable only on this computer's Tailscale IPv4 address.
// It exchanges single-use invitations, never clipboard/file/desktop contents.
const net=require('node:net');
const {once}=require('node:events');
const {setTimeout:pause}=require('node:timers/promises');
const {randomUUID}=require('node:crypto');
const {query}=require('./tailscale-setup.cjs');
const proto='notchshare.tailnet.v1';
const port=47854;
const endpoint=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
const nodeId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{3,96}$/.test(id);
const address=ip=>net.isIPv4(ip)&&ip.startsWith('100.')&&Number(ip.split('.')[1])>=64&&Number(ip.split('.')[1])<=127;
function requireOk(ok){if(!ok)throw Error('unverified');}
function node(peer,owner,local=false) {
  const ip=peer?.TailscaleIPs?.find(address);
  if(!nodeId(peer?.ID)||!ip||!owner||peer.UserID!==owner||peer.Tags?.length||
     peer.ShareeNode||peer.Expired||(!local&&peer.Online!==true)||peer.InNetworkMap===false||
     (peer.KeyExpiry && Date.parse(peer.KeyExpiry)<=Date.now()))return;
  return {id:peer.ID,ip,route:peer.CurAddr?'direct':peer.PeerRelay?'peer':peer.Active&&peer.Relay?'relay':'pending'};
}
function network(s) {
  requireOk(s.BackendState==='Running'&&s.TUN===true);
  const user=s.Self?.UserID, tailnet=s.CurrentTailnet?.StableID;
  // Self.Online reflects the control server, not whether the local TUN can listen.
  const self=node(s.Self,user,true);
  requireOk(self&&nodeId(tailnet)&&typeof user==='string'&&/^[1-9]\d{0,23}$/.test(user));
  const peers=new Map();
  for(const p of Object.values(s.Peer||{})){
    const peer=node(p,user);
    if(peer&&peer.ip!==self.ip&&peer.id!==self.id)peers.set(peer.ip,peer);
  }
  return {self,peers,user,tailnet};
}
async function verify(lookup,map,peer,remotePort) {
  const ip=peer.ip;
  requireOk(address(ip));
  const record=await lookup('whois','--json',remotePort?ip+':'+remotePort:ip);
  const n=record?.Node;
  requireOk(n?.StableID===peer.id&&n.StableTailnetID===map.tailnet&&n.User===map.user&&
    record.UserProfile?.ID===map.user&&n.MachineAuthorized===true&&
    !n.Tags?.length&&!n.Expired&&!n.ShareeNode&&n.Addresses?.includes(ip+'/32')&&
    (!n.KeyExpiry||Date.parse(n.KeyExpiry)>Date.now()));
}
// Do not accept arbitrary IPs, LAN addresses, relays, URLs or network ports from a ticket.
// Only offer a UDP socket on the exact node to which the control socket is connected.
function scopedTicket(raw,peerIP,expected) {
  const ticket=JSON.parse(raw);
  requireOk(ticket.version===1&&endpoint(expected)&&ticket.addr?.id===expected&&
    Array.isArray(ticket.addr.addrs)&&/^[a-f0-9]{32}$/.test(ticket.nonce)&&
    Number.isSafeInteger(ticket.expires)&&typeof ticket.name==='string'&&ticket.name.length<=128);
  const ip=ticket.addr.addrs.find(a=>typeof a?.Ip==='string'&&a.Ip.startsWith(peerIP+':'));
  requireOk(ip&&/^[1-9]\d{0,4}$/.test(ip.Ip.slice(peerIP.length+1))&&Number(ip.Ip.split(':')[1])<=65535);
  return JSON.stringify({version:1,name:ticket.name,nonce:ticket.nonce,expires:ticket.expires,
    addr:{id:expected,addrs:[{Ip:ip.Ip}]}});
}
function channel(socket) {
  socket.setNoDelay(true);
  socket.setTimeout(20000,()=>socket.destroy());
  let buffer=Buffer.alloc(0);
  const frames=socket.iterator({destroyOnReturn:false});
  return {
    send(data) {
      const bytes=Buffer.from(JSON.stringify(data)+'\n');
      requireOk(bytes.length<=12288&&!socket.destroyed);
      socket.write(bytes);
    },
    async read(){
      while(true){
        const end=buffer.indexOf(10);
        if(end>=0) {
          requireOk(end>0&&end<=12288);
          const obj=JSON.parse(buffer.subarray(0,end).toString('utf8'));
          buffer=buffer.subarray(end+1);
          requireOk(obj&&typeof obj==='object'&&!Array.isArray(obj));
          return obj;
        }
        const {value,done}=await frames.next();
        requireOk(!done&&buffer.length+value.length<=24576);
        buffer=Buffer.concat([buffer,value]);
      }
    }
  };
}

class Link {
  constructor({core,enabled,pin,allowed,changed=()=>{},lookup=query,authorize=verify,listenPort=port}) {
    Object.assign(this,{core,enabled,pin,allowed,changed,lookup,authorize,listenPort});
    this.sockets=new Set();this.connected=new Map();this.known=new Map();
    this.cooldown=new Map();this.pending=new Set();this.probing=new Set();
  }
  async bind(map) {
    if(this.server&&map.self.ip===this.map.self.ip && this.map.self.id===map.self.id){
      this.map=map;
      for(const [device,p] of this.connected)if(map.peers.get(p.ip)?.id!==device)this.connected.delete(device);
      return;
    }
    this.close();this.map=map;
    const server=net.createServer(socket=>{
      socket.on('error',()=>{});
      const remote=this.map?.peers.get(socket.remoteAddress);
      if(!remote||this.sockets.size>=6||this.probing.has(remote.id)||!this.enabled())return socket.destroy();
      void this.talk(socket,remote,false).catch(()=>socket.destroy());
    });
    this.server=server;
    server.maxConnections=6;
    server.on('error',()=>{if(server===this.server)this.changed('listener');});
    server.listen({host:map.self.ip,port:this.listenPort,exclusive:true});
    try{await once(server,'listening');}catch{this.close();throw Error('listener');}
  }
  close(){
    const server=this.server;this.server=null;
    if(server)server.close();
    for(const socket of this.sockets)socket.destroy();
    this.connected.clear();this.known.clear();this.cooldown.clear();this.map=undefined;
  }
  async scan(force=false) {
    if(!this.enabled()||!this.map)return;
    const map=this.map, now=Date.now();
    const peers=[...map.peers.values()].filter(p=>map.self.id<p.id&&
      !this.probing.has(p.id)&&(force||!(this.cooldown.get(p.id)>now)))
      .sort((a,b)=>(this.cooldown.get(a.id)||0)-(this.cooldown.get(b.id)||0)).slice(0,8);
    // One invitation at a time. No broadcast and no IP range scanning.
    for(const peer of peers) {
      if(!this.enabled()||this.map!==map)return;
      const socket=net.createConnection({host:peer.ip,port:this.listenPort,localAddress:map.self.ip,family:4});
      socket.on('error',()=>{});socket.setTimeout(2500,()=>socket.destroy(Error('connect_timeout')));
      this.sockets.add(socket);
      try{
        await new Promise((resolve,reject)=>{
          const fail=()=>{cleanup();reject(Error('offline'));};
          const ready=()=>{cleanup();resolve();};
          const cleanup=()=>{socket.off('close',fail);socket.off('connect',ready);};
          socket.once('close',fail);socket.once('connect',ready);
        });
        await this.talk(socket,peer,true);
        this.cooldown.set(peer.id,Date.now()+90000);
      }catch{
        this.connected.delete(peer.id);
        this.cooldown.set(peer.id,Date.now()+45000);
      }finally{this.sockets.delete(socket);socket.destroy();}
    }
  }
  async waitPair(remote,id,before,socket){
    for(let i=0;i<100;i++){
      requireOk(!socket.destroyed&&this.enabled()&&this.pending.has(remote));
      const {pairs}=await this.core.call('status');
      const matches=pairs.filter(p=>p.peer===remote&&(!id||id===p.id)&&!before.has(p.id)&&!p.confirmed);
      if(matches.length===1&&/^\d{6}$/.test(matches[0].code))return matches[0];
      await pause(120);
    }
    throw Error('pair_timeout');
  }
  async talk(socket,peer,initiator) {
    const map=this.map, {self}=map;
    const current=()=>this.enabled()&&!socket.destroyed&&this.map?.self.id===self.id&&
      this.map.self.ip===self.ip&&this.map.tailnet===map.tailnet&&this.map.user===map.user&&
      this.map.peers.get(peer.ip)?.id===peer.id;
    requireOk(current()&&socket.remoteAddress===peer.ip&&socket.localAddress===self.ip&&
      initiator===(self.id<peer.id)&&!this.probing.has(peer.id));
    this.probing.add(peer.id);this.sockets.add(socket);
    const wire=channel(socket);
    let remote,pair,mine=false,ok=false;
    try {
      await this.authorize(this.lookup,map,peer,socket.remotePort);
      requireOk(current());
      const local=await this.core.call('status');
      const nonce=randomUUID();
      if(initiator)wire.send({proto,to:peer.id,from:self.id,nonce});
      const hello=await wire.read();
      requireOk(hello.proto===proto&&hello.to===self.id&&hello.from===peer.id&&
        (initiator?hello.nonce===nonce:/^[0-9a-f-]{36}$/.test(hello.nonce)));
      if(!initiator)wire.send({proto,to:peer.id,from:self.id,nonce:hello.nonce});
      requireOk(current()&&endpoint(local.id));
      wire.send({id:local.id});
      remote=(await wire.read()).id;
      requireOk(endpoint(remote)&&remote!==local.id&&this.allowed(peer.id,remote));
      const prior=local.peers.find(p=>p.id===remote);
      // Never turn an unpair into an implicit replacement, and never disturb a LAN connection.
      const busy=!!(this.pending.size||local.pairs.length||local.pairCodeRequest||
        local.transfers?.some(t=>['transferring','accepted','sending','receiving'].includes(t.state)));
      wire.send({paired:!!prior,busy,direct:!!prior?.online&&prior.path==='direct'});
      const other=await wire.read();
      requireOk(typeof other.paired==='boolean'&&current()&&this.allowed(peer.id,remote));
      if(prior&&other.paired&&(other.direct||prior.online&&prior.path==='direct')){
        this.pin(peer.id,remote);
        this.connected.set(peer.id,{ip:peer.ip,remote,seen:Date.now()});
        this.changed();ok=true;return;
      }
      // A unilateral unpair is not a request to re-pair.
      requireOk(!!prior===other.paired&&!busy&&!other.busy&&!this.pending.size);
      const until=this.known.get(remote);
      requireOk(!until||Date.now()>until);
      this.known.set(remote,Date.now()+300000);
      this.pending.add(remote);mine=true;
      let id;
      if(initiator){
        const {ticket}=await wire.read();
        requireOk(current()&&this.allowed(peer.id,remote));
        const fields={ticket:scopedTicket(ticket,peer.ip,remote)};
        id=(await this.core.call('join',fields)).id;
      }else{
        const {ticket}=await this.core.call('invite');
        wire.send({ticket:scopedTicket(ticket,self.ip,local.id)});
      }
      pair=await this.waitPair(remote,id,new Set(local.pairs.map(p=>p.id)),socket);
      wire.send({match:pair.code});
      requireOk((await wire.read()).match===pair.code);
      await this.authorize(this.lookup,map,peer,socket.remotePort);
      requireOk(current()&&this.allowed(peer.id,remote));
      this.pin(peer.id,remote);
      wire.send({ready:true});
      requireOk((await wire.read()).ready===true&&current()&&this.allowed(peer.id,remote));
      await this.core.call('confirm_pair',{id:pair.id,accept:true});
      pair=null;
      for(let i=0;i<40;i++){
        const status=await this.core.call('status');
        if(!status.pairs.some(p=>p.peer===remote)&&status.peers.some(p=>p.id===remote)) {
          this.connected.set(peer.id,{ip:peer.ip,remote,seen:Date.now(),scoped:true});
          this.known.delete(remote);this.changed();ok=true;return;
        }
        await pause(120);
      }
      throw Error('pair_timeout');
    }finally{
      if(pair)await this.core.call('confirm_pair',{id:pair.id,accept:false}).catch(()=>{});
      if(mine)this.pending.delete(remote);
      this.probing.delete(peer.id);this.sockets.delete(socket);
      if(ok)socket.end();else socket.destroy();
    }
  }
  view() {
    const result=[];
    for(const [id,p] of this.connected){
      const node=this.map?.peers.get(p.ip);
      if(node?.id===id&&Date.now()-p.seen<200000)result.push({peer:p.remote,route:node.route});
    }
    return result;
  }
}
module.exports={Link,network,verify,scopedTicket,endpoint,nodeId,port,address};
