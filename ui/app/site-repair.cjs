'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
const {atomic}=require('../updater/common.cjs'),codex=require('./codex-repair.cjs');
const key=(...parts)=>'ns-'+crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,48);
const terminal=new Set(['succeeded','failed','blocked','not_started','timed_out','cancelled']);
const reasons={
 approval_required:'生产变更需要确认。',
 patch_prepared:'补丁已准备，仍需部署及独立复验。',
 upstream_unavailable:'源站不可用。',
 source_access_denied:'源站拒绝访问，需要人工核查授权。',
 source_verification_required:'源站需要人工核验。',
 execution_failed:'Codex 执行失败。',
 cancelled:'修复任务已取消。',
 codex_outcome_missing:'Codex 已结束，但没有提交本次尝试的明确结论。',
 codex_verification_missing:'网站未确认独立业务复核通过。',
 codex_busy:'指定 Codex 会话在排队时限内未开始这项任务。',
 codex_unavailable:'Codex 后台接口不可用，自动修复未启动。',
 codex_execution_unconfirmed:'执行回执中断，请在指定会话核对。',
};
const validDuration=ms=>Number.isSafeInteger(ms)&&ms>0&&ms<=90000;
class SiteRepairBridge{
 constructor({core,file,platform=process.platform,now=()=>Date.now(),clock=()=>performance.now(),run=codex.run,changed=()=>{},save=atomic}){
  Object.assign(this,{core,file,platform,now,clock,run,changed,save});this.rows={};this.error='';this.closed=false;this.pending=null;this.active=null;this.next=0;
  try{const v=JSON.parse(fs.readFileSync(file,'utf8'));if(v.schema!==1||!v.rows||Object.keys(v.rows).length>2048)throw Error();this.rows=v.rows;}catch(e){if(e.code!=='ENOENT')this.error='repair_storage';}
 }
 write(id,value){const rows={...this.rows,[id]:value};if(Object.keys(rows).length>2048)throw Error('repair_storage');this.save(this.file,{schema:1,rows});this.rows=rows;}
 update(modules,actor){
  if(this.closed||this.platform!=='win32'||!actor||this.pending||this.error==='repair_storage'||this.clock()<this.next)return;
  this.next=this.clock()+5000;this.pending=this.step(modules,actor).catch(e=>{this.error=e.message==='repair_storage'?'repair_storage':'repair_unavailable';this.changed(this.error);}).finally(()=>{this.pending=null;});
 }
 async action(server,name,data){return this.core.call('module_action',{module:'server-ops',name,data:{server,...data}});}
 async step(modules,actor){
  for(const server of modules.views?.['server-ops']?.servers||[]){
   if(!server.online||!server.allowed||server.site_ops?.status!=='ok')continue;
   const ops=server.site_ops;
   for(const event of ops.incidents){
    if(event.event==='resolved'||!ops.sites.some(s=>s.site_id===event.site_id&&!s.stale&&s.enabled&&['failed','degraded'].includes(s.display_status)))continue;
    const attempts=ops.repairs.filter(r=>r.incident_id===event.incident_id).sort((a,b)=>(b.updated_at||'').localeCompare(a.updated_at||''));
    if(!attempts.length){
     const incidentKey=key(server.id,event.incident_id,actor,'request');
     if(this.rows[incidentKey])continue;
     // The agent caches a request's reply, including a disabled reply issued
     // before activation. Renew the transport ID while the website continues
     // to deduplicate attempts by incident.
     const request_id=key(incidentKey,Math.floor(this.now()/60000));
     const result=await this.action(server.id,'repair_request',{request_id,incident_id:event.incident_id});
     if(result?.accepted||result?.attempt_id)this.write(incidentKey,{phase:'requested',at:this.now()});
     else if(result?.reason_code!=='repair_disabled')throw Error('repair_unavailable');
     return;
    }
    const attempt=attempts[0],id=key(server.id,attempt.attempt_id,actor);
    if(terminal.has(attempt.state)||attempt.state!=='queued'||attempt.executor_id!==actor||this.rows[id])continue;
    const claimed=await this.action(server.id,'repair_claim',{request_id:key(id,'claim'),incident_id:event.incident_id,attempt_id:attempt.attempt_id});
    if(!claimed?.accepted)return;
    if(claimed.executor_id!==actor||claimed.attempt_id!==attempt.attempt_id||claimed.incident_id!==event.incident_id||
      typeof claimed.lease_id!=='string'||!validDuration(claimed.lease_remaining_ms))throw Error('repair_unavailable');
    const expiry=this.clock()+claimed.lease_remaining_ms;
    // Durable intention before external dispatch. A restart never blindly submits twice.
    this.write(id,{phase:'intent',at:this.now()});
    await this.execute(server.id,event,attempt,claimed,id,expiry);return;
   }
  }
 }
 async execute(server,event,attempt,lease,id,expiry){
  const controller=new AbortController();
  this.active=controller;
  let receipt,complete,executionError,authority,heartbeat,count=0,stopped=false;
  const base={incident_id:event.incident_id,attempt_id:attempt.attempt_id,lease_id:lease.lease_id};
  const report=async(state,reason,final=false)=>{
   const result=await this.action(server,final?'repair_result':'repair_heartbeat',{
    ...base,...receipt,request_id:key(id,state,final?'final':++count),state,reason_code:reason,
    summary:reasons[reason]||'已取得指定会话的执行回执。',
   });
   const sameAttempt=result?.attempt_id===attempt.attempt_id&&result.incident_id===event.incident_id;
   if(sameAttempt&&terminal.has(result.state)&&(result.accepted||result.reason_code==='attempt_closed')){
    authority=result;
    return;
   }
   if(!sameAttempt||!result.accepted||final||result.state!=='running'||
      result.lease_id!==lease.lease_id||!validDuration(result.lease_remaining_ms))throw Error('repair_lease_expired');
   expiry=this.clock()+result.lease_remaining_ms;
  };
  const pulse=()=>{
   if(stopped)return;
   if(this.clock()>=expiry||authority&&authority.state!=='succeeded'){controller.abort();return;}
   if(!receipt||heartbeat||authority)return;
   heartbeat=report('running','codex_running').catch(error=>{
    // A transient transport error can be retried inside the existing lease.
    if(error.message==='repair_lease_expired')controller.abort();
   }).finally(()=>{heartbeat=null;});
  };
  const timer=setInterval(pulse,5000);
  try{
   try{
    await this.run({
     event,attempt,signal:controller.signal,clock:this.clock,
     queueUntil:Math.min(this.clock()+60000,expiry-15000),
     onReceipt:r=>{
      if(receipt)return;
      receipt=r;
      this.write(id,{phase:'running',at:this.now(),...r});
      pulse();
     },
     onComplete:r=>{complete=r;},
    });
   }catch(error){executionError=error;}
   stopped=true;
   await heartbeat;
   if(!authority&&complete?.state==='verified'&&receipt){
    // A claim in chat is only a prompt to check the independent website record.
    await report('running','codex_running');
    if(!authority)await report('failed','codex_verification_missing',true);
   }else if(!authority&&complete&&receipt){
    await report(complete.state,complete.reason,true);
   }else if(!authority){
    const uncertain=receipt||executionError?.mayHaveStarted;
    await report(uncertain?'blocked':'not_started',uncertain?'codex_execution_unconfirmed':
     executionError?.message==='codex_busy'?'codex_busy':'codex_unavailable',true);
   }
   this.write(id,{phase:authority.state,reason:authority.reason_code,at:this.now(),...receipt});
   this.error='';
  }finally{clearInterval(timer);controller.abort();this.active=null;}
 }
 close(){this.closed=true;this.active?.abort();}
}
module.exports={SiteRepairBridge,key};
