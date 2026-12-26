'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {Native}=require('./kvm.cjs');
const {ConsoleCapture}=require('./console-capture.cjs');
const {DesktopSession}=require('./desktop-session.cjs');
function clean(error){
  return /^(?:remote|kvm)_[a-z_]+$/.test(error?.message)?error.message:'remote_host_unavailable';
}
// This host owns a single session. The trial's optional device permissions
// live outside the host and must still match the request at attachment time.
class ConsoleHost {
  constructor({core,directory,permissions,platform=process.platform,onError=()=>{},
    input=(event,failed)=>new Native(event,failed),media=opts=>new ConsoleCapture(opts),
    transport=opts=>new DesktopSession(opts)}){
    Object.assign(this,{core,permissions,platform,onError,input,media,transport});
    this.file=path.join(directory,'desktop-request-settings.json');
    this.available=['darwin','win32'].includes(platform)&&typeof core.attachDesktop==='function'&&core.persistent!==false;
    this.enabled=false;this.ready=false;this.locked=false;this.closed=false;
    this.pending=Promise.resolve();this.closing=Promise.resolve();
  }
  get allowed(){return this.available&&!this.closed&&!this.locked&&(this.platform!=='darwin'||this.permissions?.desktop===true);}
  async initialize(){
    if(!this.available)return;
    if(fs.existsSync(this.file)){
      try{this.enabled=JSON.parse(fs.readFileSync(this.file,'utf8')).acceptRequests===true;}
      catch{throw Error('remote_settings_failed');}
    }
    await this.sync();
  }
  save(value){
    const temp=this.file+'.'+randomUUID();
    try{
      fs.writeFileSync(temp,JSON.stringify({acceptRequests:value}),{flag:'wx',mode:0o600});
      fs.renameSync(temp,this.file);
    }catch{throw Error('remote_settings_failed');}finally{fs.rmSync(temp,{force:true});}
  }
  async set(value){
    if(!this.available||this.closed||typeof value!=='boolean')throw Error('remote_host_unavailable');
    if(this.setting)throw Error('remote_busy');
    this.setting=true;
    try{
      if(value){
        if(this.permissions)await this.permissions.refresh();
        if(!this.allowed)throw Error(this.platform==='darwin'?'remote_mac_access':'remote_local_required');
      }else await this.stop();
      this.save(value);this.enabled=value;
      try{await this.sync();}
      catch(e){if(value){this.enabled=false;this.save(false);await this.sync().catch(()=>{});}throw e;}
      return true;
    }finally{this.setting=false;}
  }
  sync(){
    const operation=this.pending.then(async()=>{
      const ready=this.allowed&&this.enabled;
      if(!ready&&this.active)await this.stop();
      if(ready===this.ready)return;
      await this.core.call('remote_stream_host',{ready});
      this.ready=ready;
    });
    this.pending=operation.catch(()=>{});
    return operation;
  }
  async lock(value){
    this.locked=value;
    if(value)await this.stop();
    await this.sync();
  }
  async accept(id,expectedPeer,permitted=()=>true){
    if(this.active||this.setting)throw Error('remote_busy');
    if(this.ready&&this.permissions&&!this.permissions.desktop){
      await this.sync();throw Error('remote_mac_access');
    }
    if(!this.enabled||!this.allowed||!this.ready)throw Error('remote_local_required');
    const slot={id,peer:expectedPeer};this.active=slot;
    const assertOpen=()=>{
      if(slot!==this.active||!this.enabled||!this.allowed||!this.ready||!permitted())throw Error('remote_expired');
    };
    const stop=reason=>this.active===slot?this.stop(reason):this.closing;
    const check=async()=>{
      const {incoming}=await this.core.call('remote_status');
      const request=incoming.find(s=>s.id===id&&s.interactive===true&&s.state==='waiting'&&s.engine==='desktop-v1');
      if(!request||(slot.peer&&slot.peer!==request.peer))throw Error('remote_expired');
      slot.peer=request.peer;assertOpen();
    };
    try{
      await this.closing;await check();
      if(this.permissions){
        await this.permissions.refresh();
        if(!this.permissions.desktop){await this.sync();throw Error('remote_mac_access');}
      }
      assertOpen();
      slot.helper=this.input(e=>{if(['local','exit'].includes(e.event))void stop('');},e=>void stop(clean(Error(e))));
      await slot.helper.ready;assertOpen();
      slot.helper.send({op:'configure',role:'duplex',sides:'',side:'right',primary:true});
      // No streaming or input until local consent and the peer are checked.
      // The input process verifies the active unlocked local desktop first.
      await slot.helper.query();await check();
      slot.capture=this.media({onStop:stop});
      const size=await slot.capture.start();assertOpen();
      await check();
      const socket=await this.core.attachDesktop(id,slot.peer);
      if(this.active!==slot||!permitted()){socket.destroy();throw Error('remote_expired');}
      slot.socket=socket;assertOpen();
      const apply=events=>{assertOpen();slot.helper.send({op:'apply',session:id,events});};
      apply([]);
      slot.timer=setInterval(()=>{
        try{
          assertOpen();
          if(slot.session?.lastRequest && Date.now()-slot.session.lastRequest>6500){void stop('remote_expired');return;}
          slot.helper.send({op:'pulse'});
        }catch{void stop('remote_engine_failed');}
      },160);slot.timer.unref?.();
      slot.session=this.transport({...size,socket,localPointer:slot.capture.localPointer===true,
        capture:(jpeg,clientCursor)=>slot.capture.frame(jpeg,clientCursor),apply,end:stop});
      return true;
    }catch(e){
      const reason=clean(e);await stop(reason);throw Error(reason);
    }
  }
  stop(reason=''){
    const slot=this.active;
    if(!slot)return this.closing;
    this.active=null;clearInterval(slot.timer);
    if(reason)this.onError(reason);
    try{slot.helper?.send({op:'release'});}catch{}
    slot.session?.stop();slot.socket?.destroy();
    slot.capture?.stop();
    this.closing=Promise.allSettled([slot.helper?.stop(),
      this.core.call('remote_end_desktop',{id:slot.id})]).then(()=>{});
    return this.closing;
  }
  async close(){this.closed=true;await this.stop();await this.sync();}
}
module.exports={ConsoleHost};
