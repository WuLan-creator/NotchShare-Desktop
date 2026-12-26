'use strict';
const {telemetry}=require('./server-telemetry.cjs');
const {siteOps}=require('./site-ops.cjs');

// This host only queries authenticated local IPC. Agent networking belongs to Rust.
const lifecycle=new Set(['registered','starting','running','disabled','failed']);
const requestStates=new Set(['pending','recognizing','shown','submitted','verifying','accepted','rejected','refreshed','expired','cancelled','handled_elsewhere']);
const editable=new Set(['pending','shown','rejected']);
const terminal=new Set(['accepted','expired','cancelled']);
const VERIFICATION_SECONDS=120;
const REFRESH_WAIT_SECONDS=120;
const refreshOutcomes=new Set(['verified','confirmation_required','no_new_code','request_failed','timed_out']);
const errorCodes=new Set(['core_unavailable','core_timeout','module_unavailable','module_failed','module_disabled','module_missing','module_unknown','module_api','module_permission','module_action','module_invalid','module_storage','module_config','module_view_invalid','module_image_invalid','module_shortcut_unavailable','invalid_request','unknown_action','not_authorized','invalid_invitation','pair_expired','pair_rejected','server_ops_offline','server_ops_expired','server_ops_revision','server_ops_handled','server_ops_image','server_ops_limit','server_ops_storage','server_ops_pair','server_ops_answer','server_ops_protocol','server_ops_unavailable','server_ops_invalid','operation_failed']);
for(const code of ['module_start_failed','module_manifest','server_ops_not_authorized','server_ops_image_invalid','server_ops_image_limit','server_ops_queue_limit','server_ops_missing','server_ops_request_failed','server_ops_identity','server_ops_invitation','server_ops_pair_limit','server_ops_pair_failed','server_ops_pair_rejected','server_ops_pair_missing','server_ops_pair_expired','server_ops_failed','server_ops_attempt_limit','server_ops_revoke_pending'])errorCodes.add(code);
const fixedError=value=>errorCodes.has(value)?value:typeof value==='string'&&/^server_ops_[a-z_]+$/.test(value)?'server_ops_failed':'module_failed';
errorCodes.add('server_ops_job_closed');
const str=(value,max=256)=>typeof value==='string'?value.slice(0,max):'';
const number=value=>Number.isFinite(value)?value:0;
const key=r=>JSON.stringify([r.server,r.id,r.revision]);
const live=(r,now)=>(editable.has(r.state)||r.state==='recognizing')&&r.expires>now&&r.failures<3;
const virtual=id=>typeof id==='string'&&id.startsWith('feed-');
const feedId=id=>virtual(id)&&/^feed-[A-Za-z0-9_-]{1,96}$/.test(id);
function configuredOrigin(endpoint){
  try{const u=new URL(endpoint);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash?u.origin:'';}catch{return '';}
}
const detailFields=new Set(['component','last_success_at','next_expected_at','http_status','latency_ms','consecutive_failures']);
const online=(v,r)=>v?.servers.some(s=>s.id===r.server&&s.online&&s.allowed&&s.manualOnline!==false);
const actionable=(v,r,now)=>editable.has(r.state)&&live(r,now)&&!!r.image_base64&&online(v,r);
function image(mime,data){
  if(!['image/png','image/jpeg'].includes(mime)||typeof data!=='string'||!data.length||data.length>349528||data.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))return null;
  const bytes=Buffer.from(data,'base64');
  if(bytes.length>256*1024||bytes.toString('base64')!==data)return null;
  let width=0,height=0;
  if(mime==='image/png'){
    if(bytes.length<24||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes.toString('ascii',12,16)!=='IHDR')return null;
    width=bytes.readUInt32BE(16);height=bytes.readUInt32BE(20);
  }else{
    if(bytes[0]!==255||bytes[1]!==216)return null;
    for(let i=2;i+4<=bytes.length;){
      if(bytes[i]!==255)break;
      const marker=bytes[i+1];if(marker===217||marker===218)break;
      const length=bytes.readUInt16BE(i+2);if(length<2||i+2+length>bytes.length)break;
      if([192,193,194].includes(marker)&&length>=7){height=bytes.readUInt16BE(i+5);width=bytes.readUInt16BE(i+7);break;}
      i+=length+2;
    }
  }
  if(!width||!height||width>4096||height>4096||width*height>4194304)return null;
  return {image_mime:mime,image_base64:data};
}
function summary(item){
  return {id:str(item.id,64),title:str(item.title,128),enabled:item.enabled===true,state:lifecycle.has(item.state)?item.state:'failed',error:item.error?fixedError(item.error):'',permissions:Array.isArray(item.permissions)?item.permissions.filter(p=>typeof p==='string'&&/^[a-z][a-z0-9.-]{0,63}$/.test(p)).slice(0,32):[],priority:number(item.priority)};
}
function view(raw,now){
  if(!raw||raw.id!=='server-ops'||!Array.isArray(raw.servers)||!Array.isArray(raw.pairs)||!Array.isArray(raw.requests))throw new Error('module_view_invalid');
  const result={id:'server-ops',enabled:raw.enabled===true,state:lifecycle.has(raw.state)?raw.state:'failed',error:raw.error?fixedError(raw.error):'',servers:[],pairs:[],requests:[]};
  if(!result.enabled)return result;
  for(const name of ['total_pending','deferred_count'])if(Number.isSafeInteger(raw[name])&&raw[name]>=0)result[name]=raw[name];
  result.servers=raw.servers.slice(0,64).map(s=>({id:str(s.id),name:str(s.name,128),online:s.online===true,allowed:s.allowed===true,site_ops:siteOps(s.site_ops,s.online===true,now*1000),telemetry:telemetry(s.telemetry)}));
  result.jobs=(Array.isArray(raw.jobs)?raw.jobs:[]).slice(0,64).filter(j=>['queued','running','waiting_verification','expired','completed','failed'].includes(j.state)).map(j=>({server:str(j.server),job_id:str(j.job_id,96),job_name:str(j.job_name,128),state:j.state,updated_at:number(j.updated_at)}));
  result.pairs=raw.pairs.filter(p=>p.expires>now).slice(0,64).map(p=>({id:str(p.id),name:str(p.name,128),code:/^\d{6}$/.test(p.code)?p.code:'',expires:number(p.expires)}));
  result.requests=raw.requests.slice(0,8).filter(r=>r&&typeof r.id==='string'&&r.id&&typeof r.server==='string'&&r.server&&Number.isSafeInteger(r.revision)&&r.revision>=0).map(r=>{
    const v={server:str(r.server),id:str(r.id),revision:number(r.revision),job_id:str(r.job_id),job_name:str(r.job_name,128),state:requestStates.has(r.state)?r.state:'cancelled',expires:number(r.expires),failures:number(r.failures),auto_allowed:r.auto_allowed===true,auto_attempts:Math.min(2,Math.max(0,number(r.auto_attempts)))};
    if(typeof r.window_id==='string'&&/^[A-Za-z0-9_-]{1,96}$/.test(r.window_id)&&Number.isSafeInteger(r.opened_at)&&Number.isSafeInteger(r.window_expires)&&r.window_expires>r.opened_at&&r.window_expires<=r.opened_at+VERIFICATION_SECONDS){
      Object.assign(v,{window_id:r.window_id,opened_at:r.opened_at,window_expires:r.window_expires,auto_refresh_allowed:r.auto_refresh_allowed===true});
    }
    if(v.expires<=now&&!terminal.has(v.state))v.state='expired';
    if(refreshOutcomes.has(r.refresh_outcome))v.refresh_outcome=r.refresh_outcome;
    if(Number.isSafeInteger(r.refresh_command_until))v.refresh_command_until=r.refresh_command_until;
    if(r.handled_by)v.handled_by=str(r.handled_by,128);
    if(r.error)v.error=fixedError(r.error);
    if(live(v,now)){
      const content=image(r.image_mime,r.image_base64);
      if(content)Object.assign(v,content);else v.error='module_image_invalid';
    }
    return v;
  });
  return result;
}

class ModuleHost {
  constructor({core,feeds,pollDelay=()=>1000,changed=()=>{},expand=()=>{},restore,hold=()=>{},canCollapse=()=>true,notify=()=>{},now=()=>Date.now(),setTimer=setTimeout,clearTimer=clearTimeout}){
    Object.assign(this,{core,feeds,pollDelay,changed,expand,restore,hold,canCollapse,notify,now,setTimer,clearTimer});
    this.native={items:[],views:{},error:''};this.feedActions=new Set();this.feedSubmitted=new Map();
    this.state={items:[],views:{},focusRequest:0,urgent:0,error:'',shortcutError:''};
    this.requestDeadlines=new Map();this.refreshDeadlines=new Map();this.announced=new Set();this.hidden=new Set();this.focused=false;this.held=false;this.deadline=0;this.successAt=0;this.generation=0;this.closed=false;
  }
  publish(){if(!this.closed)this.changed(this.state,this.native);}
  start(){this.update();this.timer=this.setTimer(()=>this.tick(),this.deadline||this.state.urgent?1000:this.pollDelay());}
  tick(){if(this.closed)return;if(!this.feeds){this.reconcile();this.publish();}this.update();this.timer=this.setTimer(()=>this.tick(),this.deadline||this.state.urgent?1000:this.pollDelay());}
  // Deliberately returns immediately; slow module IPC must never delay desktop polling.
  update(){
    if(this.closed)return;
    if(this.feeds)this.refreshFeeds();
    if(this.pending)return;
    const generation=this.generation;
    this.pending=this.load(generation).catch(()=>{if(!this.closed&&generation===this.generation){this.native={items:[],error:'module_unavailable',views:{}};this.combine();}}).finally(()=>{this.pending=null;});
  }
  boundedView(raw){
    const requests=raw.requests.map(r=>{
      if(!r||(!editable.has(r.state)&&r.state!=='recognizing'))return r;
      const id=r.window_id?JSON.stringify([r.server,r.job_id,r.window_id]):key(r);
      const deadline=Math.min(r.expires,r.window_id&&Number.isFinite(r.window_expires)?r.window_expires:Infinity,this.requestDeadlines.get(id)??this.now()/1000+VERIFICATION_SECONDS);
      this.requestDeadlines.set(id,deadline);
      return {...r,expires:deadline};
    });
    if(this.requestDeadlines.size>512)this.requestDeadlines=new Map([...this.requestDeadlines].slice(-256));
    return view({...raw,requests},this.now()/1000);
  }
  refreshFeeds(){
    if(this.closed||!this.feeds)return;
    try{
      const snap=this.feeds.snapshot(),rows=new Map(this.feeds.view().filter(r=>feedId(r.id)).map(r=>[r.id,r]));
      const servers=snap.servers.filter(s=>rows.has(s.id)).slice(0,64);
      const manual=new Set(servers.filter(s=>rows.get(s.id).manual===true).map(s=>s.id));
      const requests=snap.requests.filter(r=>r&&manual.has(r.server)).map(r=>({...r,auto_allowed:false,auto_refresh_allowed:false,auto_attempts:0}));
      const ok=r=>editable.has(r.state)&&r.failures<3&&r.expires>this.now()/1000&&r.image_base64&&rows.get(r.server)?.manualOnline===true;
      requests.sort((a,b)=>Number(!!ok(b))-Number(!!ok(a))||a.expires-b.expires);
      const f=this.boundedView({id:'server-ops',state:'running',enabled:true,pairs:[],servers,requests:requests.slice(0,8)});
      f.servers.forEach((s,i)=>{
        const labels=servers[i].reasonLabels;
        s.reasonLabels=Object.fromEntries(Object.entries(labels&&typeof labels==='object'?labels:{}).filter(([k,v])=>/^[a-zA-Z0-9_-]{1,96}$/.test(k)&&!['constructor','__proto__','prototype'].includes(k)&&typeof v==='string').slice(0,256).map(([k,v])=>[k,str(v,512)]));
        const config=rows.get(s.id);
        s.name=str(config.name,128);
        s.websiteOrigin=configuredOrigin(config.endpoint);
        s.manualEnabled=config.manual===true;
        s.manualOnline=!!s.name&&!!s.websiteOrigin&&s.manualEnabled&&config.manualOnline===true;
        if(Array.isArray(servers[i].detailFields))s.detailFields=[...new Set(servers[i].detailFields.filter(k=>detailFields.has(k)))];
      });
      for(const [k,old] of this.feedSubmitted){
        const r=f.requests.find(r=>key(r)===k);
        if(!r||!editable.has(r.state)||r.failures!==old.failures||r.state==='rejected'&&old.state!=='rejected'){this.feedSubmitted.delete(k);continue;}
        r.state='submitted';delete r.image_base64;delete r.image_mime;
      }
      f.total_pending=f.requests.filter(r=>live(r,this.now()/1000)).length+requests.slice(8).filter(r=>live(r,this.now()/1000)).length;
      this.feedView=f;
    }catch{this.feedView=null;}
    this.combine();
  }
  combine(){
    const {items,views,error}=this.native,n=views['server-ops'],f=this.feedView;
    this.state={...this.state,items,views,error,nativeItems:this.feeds?items:undefined};
    if(f?.servers.length){
      const servers=[...(n?.servers||[]),...f.servers];
      const now=this.now()/1000, requests=[...(n?.requests||[]),...f.requests];
      const rank=r=>actionable({servers},r,now)?0:key(r)===this.target?1:live(r,now)?2:3;
      requests.sort((a,b)=>rank(a)-rank(b)||(key(a)===this.target?-1:key(b)===this.target?1:a.expires-b.expires));
      const total=(n?.total_pending??n?.requests.filter(r=>live(r,now)).length??0)+f.total_pending;
      const merged={...f,...n,enabled:true,state:'running',servers,requests:requests.slice(0,8),total_pending:total,deferred_count:Math.max(0,total-8)};
      this.state.views={...views,'server-ops':merged};
      this.state.items=[...items.filter(i=>i.id!=='server-ops'),{...summary({id:'server-ops',title:'网站',...items.find(i=>i.id==='server-ops')}),enabled:true,state:'running'}];
    }
    this.reconcile();this.publish();
  }
  async load(generation){
    const list=await this.core.call('module_list');
    if(this.closed||generation!==this.generation)return;
    if(!list||!Array.isArray(list.modules))throw new Error('module_view_invalid');
    const items=list.modules.slice(0,64).map(summary),views={};
    await Promise.all(items.filter(m=>m.enabled&&m.id==='server-ops').map(async m=>{
      try{
        const raw=await this.core.call('module_view',{module:m.id});
        if(this.closed||generation!==this.generation)return;
        views[m.id]=this.boundedView({...raw,servers:raw.servers.filter(s=>!virtual(s.id)),requests:raw.requests.filter(r=>r&&!virtual(r.server)),jobs:raw.jobs?.filter(j=>!virtual(j.server))});
      }
      catch(e){views[m.id]={id:m.id,enabled:true,state:'failed',error:fixedError(e.message),servers:[],pairs:[],requests:[]};}
    }));
    if(this.closed||generation!==this.generation)return;
    this.native={items,views,error:''};this.combine();
  }
  acquire(){if(!this.held){this.hold(true);this.held=true;}}
  release(){if(this.held){this.hold(false);this.held=false;}}
  reconcile(){
    const now=this.now(),v=this.state.views['server-ops'];
    if(v){
      // Expiry also runs while an IPC update is stalled, so old images cannot linger.
      const expiredPending=v.requests.filter(r=>r.expires<=now/1000&&(editable.has(r.state)||r.state==='refreshed')).length;
      if(v.total_pending!==undefined)v.total_pending=Math.max(0,v.total_pending-expiredPending);
      v.requests=v.requests.map(r=>{
        const requestKey=key(r), waiting=this.refreshDeadlines.get(requestKey);
        const sameCommand=!waiting?.commandUntil||waiting.commandUntil===r.refresh_command_until;
        if(r.refresh_outcome&&sameCommand){
          this.refreshDeadlines.delete(requestKey);
        }else if(waiting&&(editable.has(r.state)||r.state==='refreshed'||r.state==='expired')){
          if(r.state==='refreshed'&&sameCommand)waiting.expires=Math.min(waiting.expires,r.expires);
          const expires=waiting.expires;
          const timedOut=expires<=now/1000;
          return {...r,state:timedOut?'expired':'refreshed',expires,refresh_outcome:undefined,refresh_timed_out:timedOut,
            image_base64:undefined,image_mime:undefined,error:undefined};
        }
        if(r.expires<=now/1000&&!terminal.has(r.state)){
          return {server:r.server,id:r.id,revision:r.revision,job_id:r.job_id,job_name:r.job_name,state:'expired',expires:r.expires,failures:r.failures};
        }
        return r;
      });
      v.pairs=v.pairs.filter(p=>p.expires>now/1000);
    }
    const requests=v?.enabled&&v.state!=='failed'?v.requests:[],urgent=requests.filter(r=>live(r,now/1000));
    const count=v?.enabled&&v.state!=='failed'?Math.max(urgent.length,v.total_pending||0):0;
    this.state={...this.state,urgent:count};
    const servers=new Set(v?.servers.filter(s=>s.allowed&&s.online&&s.manualOnline!==false).map(s=>s.id));
    for(const id of this.announced)if(!servers.has(JSON.parse(id)[0]))this.announced.delete(id);
    const eligible=urgent.filter(r=>actionable(v,r,now/1000)&&!this.hidden.has(key(r)));
    const current=requests.find(r=>key(r)===this.target);
    const fresh=eligible.filter(r=>!this.announced.has(key(r)));
    // Finish the current input before presenting another queued card.
    const next=eligible.includes(current)?null:(fresh[0]||(this.deadline&&eligible[0]));
    if(next){
      this.show(next,false);
      if(fresh.length){
        const id=key(next);
        try{this.notify({count},()=>this.activate(id));}catch{this.state={...this.state,error:'module_notification_failed'};}
      }
    }else if(this.deadline){
      if(eligible.includes(current)){this.successAt=0;this.deadline=Math.min(this.deadline,current.expires*1000);}
      else if(current&&online(v,current)&&current.state==='accepted')this.successAt||=now+3000;
      else if(!current||!online(v,current)||!['submitted','verifying','refreshed'].includes(current.state))this.collapse();
      if(this.deadline&&(now>=this.deadline||(this.successAt&&now>=this.successAt)))this.collapse();
    }else if(this.focused&&!eligible.length)this.focus(false);
    if(v)v.attentionKey=this.target;
  }
  show(r,activate){
    this.target=key(r);this.announced.add(this.target);
    if(this.announced.size>512)this.announced.delete(this.announced.values().next().value);
    this.state.views['server-ops'].attentionKey=this.target;
    this.state={...this.state,focusRequest:this.state.focusRequest+1};
    this.deadline=Math.min(this.now()+VERIFICATION_SECONDS*1000,r.expires*1000);this.successAt=0;
    this.acquire();this.expand(true,activate);
  }
  collapse(){if(!this.deadline)return;this.dismiss();const close=this.canCollapse();if(this.restore)this.restore(close);else if(close)this.expand(false,false);}
  dismiss(){this.target=undefined;this.deadline=0;this.successAt=0;if(this.focused){this.focused=false;this.hold(false);}this.release();}
  activate(id,explicit=false){
    if(this.closed||(!explicit&&id&&this.target&&id!==this.target))return false;
    const v=this.state.views['server-ops'];
    const r=v?.requests.find(r=>(!id||id===key(r))&&(explicit||!this.hidden.has(key(r)))&&actionable(v,r,this.now()/1000));
    if(!r)return false;
    if(explicit)this.hidden.delete(key(r));
    this.show(r,true);this.publish();return true;
  }
  focus(value){
    if(this.closed||this.focused===(value===true))return;
    this.focused=value===true;this.hold(this.focused);
    if(!this.focused)this.reconcile();
  }
  shortcut(available){this.state={...this.state,shortcutError:available?'':'module_shortcut_unavailable'};this.publish();}
  async action(action,fields={}){
    if(action==='module_list')return {modules:this.state.items};
    if(!fields||!this.state.items.some(m=>m.id===fields.module))throw new Error('module_unknown');
    if(action==='module_view'){
      if(fields.module!=='server-ops')throw new Error('module_unavailable');
      return this.state.views['server-ops']||{id:'server-ops',enabled:false,state:'registered',error:this.state.error,servers:[],pairs:[],requests:[]};
    }
    const feed=action==='module_action'&&virtual(fields.data?.server);
    if(feed&&(!this.feeds||!feedId(fields.data.server)||!['shown','later','submit','refresh'].includes(fields.name)))throw Error('module_action');
    if(!feed&&!this.native.items.some(m=>m.id===fields.module))throw Error('module_unknown');
    let payload;
    if(action==='module_config'){
      if(typeof fields.enabled!=='boolean')throw new Error('invalid_request');
      payload={module:fields.module,enabled:fields.enabled};
    }else if(action==='module_action'){
      if(fields.module!=='server-ops')throw new Error('module_action');
      const data=fields.data;
      if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('invalid_request');
      const text=(name,max=256)=>{if(typeof data[name]!=='string'||!data[name].trim()||data[name].length>max)throw new Error('invalid_request');return data[name];};
      let safe;
      switch(fields.name){
        case 'pair_join':safe={ticket:text('ticket',8192)};break;
        case 'pair_confirm':if(typeof data.accept!=='boolean')throw new Error('invalid_request');safe={id:text('id'),accept:data.accept};break;
        case 'revoke':safe={server:text('server')};break;
        case 'repair_request':
          safe={server:text('server'),request_id:text('request_id',96),incident_id:text('incident_id',96)};
          if(!/^[A-Za-z0-9_-]+$/.test(safe.request_id)||!/^[A-Za-z0-9_-]+$/.test(safe.incident_id))throw new Error('invalid_request');
          if(!this.state.views['server-ops']?.servers.some(s=>s.id===safe.server&&s.allowed&&s.online&&s.site_ops?.incidents.some(i=>i.incident_id===safe.incident_id&&i.event!=='resolved')))throw new Error('server_ops_offline');
          break;
        case 'submit':case 'refresh':case 'auto_refresh':case 'shown':case 'later':case 'auto_claim':case 'auto_release':
          if(!Number.isSafeInteger(data.revision)||data.revision<0)throw new Error('invalid_request');
          safe={server:text('server'),id:text('id'),revision:data.revision};
          if(feed){
            if(!online(this.state.views['server-ops'],safe))throw Error('server_ops_offline');
            const current=this.state.views['server-ops'].requests.find(r=>key(r)===key(safe));
            if(!current)throw Error('server_ops_revision');
            if(fields.name==='submit'&&!actionable(this.state.views['server-ops'],current,this.now()/1000))throw Error('server_ops_handled');
          }
          if(['submit','refresh','auto_refresh','auto_claim','auto_release'].includes(fields.name)&&!this.state.views['server-ops']?.servers.some(s=>s.id===safe.server&&s.online&&s.allowed))throw new Error('server_ops_offline');
          if(fields.name==='auto_refresh'){
            const current=this.state.views['server-ops']?.requests.find(r=>key(r)===key(safe));
            if(!current||!current.auto_allowed||!current.auto_refresh_allowed||current.auto_attempts!==1||current.state!=='rejected'||current.window_expires<=this.now()/1000)throw new Error('server_ops_handled');
          }
          if(['auto_claim','auto_release'].includes(fields.name)){
            const current=this.state.views['server-ops']?.requests.find(r=>key(r)===key(safe));
            if(!current||!current.auto_allowed||!live(current,this.now()/1000))throw new Error('server_ops_handled');
          }
          if(fields.name==='refresh'){
            const current=this.state.views['server-ops']?.requests.find(r=>key(r)===key(safe));
            if(!current)throw new Error('server_ops_revision');
            if(!['pending','shown','rejected','expired'].includes(current.state)||current.failures>=3)throw new Error('server_ops_handled');
          }
          if(fields.name==='submit'){
            const current=this.state.views['server-ops']?.requests.find(r=>r.server===safe.server&&r.id===safe.id);
            if(!current||current.revision!==safe.revision)throw new Error('server_ops_revision');
            if(!live(current,this.now()/1000))throw new Error('server_ops_handled');
            if(!current.image_base64)throw new Error('module_image_invalid');
            safe.answer=text('answer',128);
          }
          break;
        default:throw new Error('module_action');
      }
      payload={module:'server-ops',name:fields.name,data:safe};
    }else throw new Error('unknown_action');
    const feedKey=feed?key(payload.data):null,send=feed&&['submit','refresh'].includes(fields.name);
    if(send&&this.feedActions.has(feedKey))throw Error('server_ops_handled');
    if(send)this.feedActions.add(feedKey);
    try{
      const result=feed?(send?await this.feeds.action(action,payload):true):await this.core.call(action,payload);
      if(this.closed||result===false)return false;
      if(fields.name==='repair_request'&&result?.accepted!==true)throw new Error('server_ops_handled');
      // Discard any update that began before this mutation (disable/revoke/submit).
      if(!feed)this.generation++;
      const v=feed?this.feedView:this.native.views['server-ops'];
      if(send&&!v?.requests.some(r=>key(r)===feedKey))return true;
      if(action==='module_config'){
        this.native={...this.native,items:this.native.items.map(m=>m.id===fields.module?{...m,enabled:fields.enabled,state:fields.enabled?'starting':'disabled',error:''}:m),views:fields.module==='server-ops'?{}:this.native.views};
        if(!fields.enabled&&fields.module==='server-ops'){
          for(const collection of [this.requestDeadlines,this.refreshDeadlines,this.announced,this.hidden])for(const id of collection.keys())if(!virtual(JSON.parse(id)[0]))collection.delete(id);
        }
      }else if(v){
        const data=payload.data;
        if(send&&fields.name==='submit'){const r=v.requests.find(r=>key(r)===feedKey);this.feedSubmitted.set(feedKey,{state:r.state,failures:r.failures});}
        if(fields.name==='revoke'){v.servers=v.servers.filter(s=>s.id!==data.server);v.requests=v.requests.filter(r=>r.server!==data.server);v.jobs=v.jobs?.filter(j=>j.server!==data.server);}
        if(fields.name==='submit'&&v.total_pending!==undefined)v.total_pending=Math.max(0,v.total_pending-1);
        const reportedWait=result?.refresh_wait_seconds;
        const waitSeconds=Number.isSafeInteger(reportedWait)&&reportedWait>0&&reportedWait<=REFRESH_WAIT_SECONDS?reportedWait:30;
        const refreshDeadline=this.now()/1000+waitSeconds;
        const commandUntil=Number.isSafeInteger(result?.refresh_command_until)?result.refresh_command_until:undefined;
        if(fields.name==='refresh'){
          this.refreshDeadlines.set(key(data),{expires:refreshDeadline,commandUntil});
          if(this.refreshDeadlines.size>512)this.refreshDeadlines=new Map([...this.refreshDeadlines].slice(-256));
        }
        if(['submit','refresh','auto_refresh'].includes(fields.name))v.requests=v.requests.map(r=>key(r)===key(data)?{...r,image_base64:undefined,image_mime:undefined,state:fields.name==='submit'?'submitted':'refreshed',expires:fields.name==='refresh'?refreshDeadline:r.expires,refresh_outcome:undefined,refresh_timed_out:false,refresh_command_until:commandUntil}:r);
        if(fields.name==='later'){this.hidden.add(key(data));if(this.hidden.size>512)this.hidden.delete(this.hidden.values().next().value);}
      }
      this.combine();
      // The next tick fetches authoritative results; do not wait on agent networking.
      if(!feed&&!this.pending)this.update();
      if(fields.name==='revoke'&&result?.remote_confirmed===false)throw new Error('server_ops_revoke_pending');
      // Only list/view deliver data. Action replies cannot smuggle image/answer fields.
      return result===false?false:true;
    }catch(e){throw new Error(fixedError(feed?(e.code||e.message):e.message));}
    finally{if(send)this.feedActions.delete(feedKey);if(payload?.data?.answer!==undefined)payload.data.answer='';if(fields?.data?.answer!==undefined)fields.data.answer='';}
  }
  diagnostic(){
    return {items:this.state.items.map(m=>({id:m.id,enabled:m.enabled,state:m.state})),counts:{modules:this.state.items.length,urgent:this.state.urgent,servers:this.state.views['server-ops']?.servers.length||0,pairs:this.state.views['server-ops']?.pairs.length||0,requests:this.state.views['server-ops']?.requests.length||0}};
  }
  close(){this.closed=true;this.clearTimer(this.timer);this.dismiss();this.native={items:[],views:{},error:''};this.feedView=null;this.state={items:[],views:{},focusRequest:0,urgent:0,error:'',shortcutError:''};for(const x of [this.feedSubmitted,this.feedActions,this.requestDeadlines,this.refreshDeadlines,this.announced,this.hidden])x.clear();}
}
const notificationText={title:'NotchShare · 人工验证',body:count=>`${count} 项请求等待处理，点击打开。`};
module.exports={ModuleHost,notificationText,actionable};
