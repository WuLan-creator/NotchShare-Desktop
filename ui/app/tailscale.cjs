'use strict';
const fs=require('node:fs'),path=require('node:path');
const {atomic}=require('../updater/common.cjs');
const setup=require('./tailscale-setup.cjs');
const {Link,network,endpoint,nodeId,verify}=require('./tailscale-link.cjs');
const pause=require('node:timers/promises').setTimeout;
const blank=()=>({version:1,enabled:false,owner:'',pins:{},blocked:[]});
const failures=new Set(['unverified','missing','unsupported','download','integrity','installer','login','listener','changed','approval','storage','offline','busy']);
class Tailscale {
  constructor({directory,core,shell,request,locked,changed,driver=setup,transport=Link,platform=process.platform}) {
    Object.assign(this,{core,shell,request,locked,changed,driver,platform});
    this.file=path.join(directory,'tailscale-connections.json');
    this.installed=!!driver.cli(platform);
    this.config=blank();this.state='off';this.channel='';this.error='';this.closed=false;
    this.link=new transport({core,lookup:driver.query,enabled:()=>this.enabled(),allowed:(...args)=>this.allowed(...args),
      pin:(...args)=>this.pin(...args),changed:error=>{if(error)this.error=error;this.changed();}});
    try{
      const st=fs.lstatSync(this.file);
      if(!st.isFile()||st.size>64000)throw Error('storage');
      const c=JSON.parse(fs.readFileSync(this.file,'utf8'));
      if(c.version!==1||typeof c.enabled!=='boolean'||typeof c.owner!=='string'||!c.pins||
        !Object.entries(c.pins).every(([n,id])=>nodeId(n)&&endpoint(id))||
        !Array.isArray(c.blocked)||!c.blocked.every(endpoint))throw Error('storage');
      this.config=c;
    }catch(e){if(e.code!=='ENOENT')this.error='storage';}
  }
  write(fields) {
    const next={...this.config,...fields};
    if(this.error==='storage'||JSON.stringify(next).length>60000)throw Error('storage');
    try{atomic(this.file,next);}catch{throw Error('storage');}
    this.config=next;
  }
  enabled(){return !this.closed&&this.config.enabled&&!this.locked()&&Date.now()>=(this.manualUntil||0);}
  allowed(n,id) {
    const pins=this.config.pins;
    return this.enabled()&&nodeId(n)&&endpoint(id)&&!Object.hasOwn(Object.prototype,n)&&
      (!pins[n]||pins[n]===id)&&!Object.entries(pins).some(([k,v])=>v===id&&n!==k)&&
      !this.config.blocked.includes(id);
  }
  pin(n,id) {
    if(!this.allowed(n,id))throw Error('unverified');
    if(this.config.pins[n]!==id)this.write({pins:{...this.config.pins,[n]:id}});
  }
  forget(id) {
    if(!endpoint(id)||this.config.blocked.includes(id))return;
    this.write({blocked:[...this.config.blocked,id]});
    this.link.close();
    this.schedule(1500);
  }
  manual(){
    if(this.link.pending.size)throw Error('pair_locked');
    this.manualUntil=Date.now()+121000;
  }
  view(){
    return {enabled:this.config.enabled,installed:this.installed,state:this.state,error:this.error,
      channel:this.channel,links:this.config.enabled?this.link.view():[],supported:!!setup.sources[this.platform]&&process.arch==='x64'};
  }
  progress(state,channel='') {this.state=state;this.channel=channel;this.changed();}
  schedule(ms=45000) {
    clearTimeout(this.timer);
    if(this.closed||!this.config.enabled||this.locked())return;
    this.timer=setTimeout(()=>this.update(false),ms);
    this.timer.unref?.();
  }
  start(){if(this.config.enabled)this.schedule(250);}
  stop(){this.closed=true;clearTimeout(this.timer);this.job?.abort();this.link.close();}
  lock(){
    if(this.locked()){this.job?.abort();this.link.close();clearTimeout(this.timer);this.state='off';this.channel='';}
    else this.schedule(1000);
  }
  action(action){
    if(this.closed||this.locked())throw Error('site_unavailable');
    if(action==='tailscale_disable'){
      this.write({enabled:false});
      this.job?.abort();this.link.close();clearTimeout(this.timer);
      this.error='';this.progress('off');return true;
    }
    if(action==='tailscale_help')return this.shell.openExternal(setup.external[this.platform]);
    if(this.job)throw Error('site_busy');
    if(action==='tailscale_refresh'&&this.config.enabled){void this.update(false,true);return true;}
    if(action!=='tailscale_enable'||!this.core.persistent||!this.view().supported)throw Error('invalid_request');
    void this.update(true,true);return true;
  }
  async update(interactive,force=false){
    if(this.job||this.closed||this.locked())return;
    const control=new AbortController();this.job=control;
    const {signal}=control;
    const ctx={platform:this.platform,request:this.request,shell:this.shell,signal,
      progress:(s,c)=>{if(!signal.aborted)this.progress(s,c);}};
    try{
      if(this.error==='storage')return;
      if(interactive||this.state==='off')this.progress('checking');
      this.error='';
      this.installed=!!this.driver.cli(this.platform);
      if(!this.installed){
        if(!interactive)throw Error('missing');
        await this.driver.install(ctx);this.installed=true;
      }
      signal.throwIfAborted();
      let s;
      for(let i=0;i<(interactive?10:1);i++){
        try{s=await this.driver.query('status','--json');}catch{}
        if(s&&s.BackendState!=='Starting')break;
        await pause(1100,null,{signal});
      }
      if(s?.BackendState==='NeedsMachineAuth')throw Error('approval');
      if(s?.BackendState!=='Running'){
        if(!interactive)throw Error(s?'login':'offline');
        this.progress('login');
        await this.driver.login(ctx);
        s=await this.driver.query('status','--json');
      }
      if(s?.BackendState!=='Running')throw Error(s?.BackendState==='NeedsMachineAuth'?'approval':'login');
      const map=network(s);
      const owner=[map.tailnet,map.user,map.self.id].join('.');
      if(owner!==this.config.owner){
        this.link.close();
        if(!interactive)throw Error('changed');
        await verify(this.driver.query,map,map.self);
        signal.throwIfAborted();
        if(this.config.owner && this.config.owner!==owner) {
          // The change must be acknowledged on the local device. Existing pins stay in force.
          this.write({enabled:false,owner:''});throw Error('changed');
        }
      }
      signal.throwIfAborted();
      if(interactive){this.manualUntil=0;this.write({enabled:true,owner});}
      if(!this.enabled())return;
      await this.link.bind(map);
      signal.throwIfAborted();
      this.progress('running');
      await this.link.scan(force);
      signal.throwIfAborted();
      this.changed();
    }catch(e){
      if(!signal.aborted){
        this.link.close();this.error=failures.has(e.message)?e.message:'offline';
        this.progress('error');
      }
    }finally{
      this.job=null;this.schedule(this.state==='running'&&!this.link.view().length?20000:60000);
    }
  }
}
module.exports={Tailscale};
