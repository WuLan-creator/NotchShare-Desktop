'use strict';
const {VerificationConversation}=require('./verification-conversation.cjs');
const {VERIFICATION_PROMPT}=require('./kimi.cjs');
// Ephemeral OCR for user-owned websites. Agent grants the atomic two-attempt lease.
class CaptchaAssistant {
 constructor({host,kimi,now=()=>Date.now(),changed}){Object.assign(this,{host,kimi,now});this.conversation=new VerificationConversation({now,changed});this.active=null;this.tried=new Set();this.closed=false;}
 update(state){
  if(this.closed)return;
  const view=state.views['server-ops'],requests=view?.enabled?view.requests:[];
  this.conversation.update(view);
  if(this.active){const r=requests.find(r=>r.server===this.active.server&&r.id===this.active.id&&r.revision===this.active.revision);if(!r||!view.servers.some(s=>s.id===r.server&&s.allowed&&s.online)||r.expires*1000<=this.now()||!['pending','shown','recognizing'].includes(r.state))this.active.controller.abort();return;}
  let configured=false;try{configured=this.kimi.status().configured;}catch{return;}if(!configured)return;
  const r=requests.find(r=>r.auto_allowed===true&&view.servers.some(s=>s.id===r.server&&s.online&&s.allowed)&&r.expires*1000>this.now()+2500&&
    ((['pending','shown'].includes(r.state)&&(r.auto_attempts||0)<2&&r.image_base64)||
      (r.state==='rejected'&&r.auto_refresh_allowed===true&&r.auto_attempts===1)));
  if(!r)return;
  const key=JSON.stringify([r.server,r.id,r.revision,r.state==='rejected'?'refresh':r.auto_attempts||0]);
  if(this.tried.has(key))return;this.tried.add(key);if(this.tried.size>512)this.tried=new Set([...this.tried].slice(-256));
  const controller=new AbortController();this.active={server:r.server,id:r.id,revision:r.revision,controller};
  this.pending=this.run(r,controller).finally(()=>{this.active=null;this.host.update();});
 }
 async run(r,controller){
  const data={server:r.server,id:r.id,revision:r.revision};
  const action=name=>this.host.action('module_action',{module:'server-ops',name,data:{...data}});
  if(r.state==='rejected'){try{await action('auto_refresh');}catch{/* The original rejected card keeps the manual refresh button. */}return;}
  let claimed=false,answer='',entry;
  try{
   await action('auto_claim');claimed=true;
   if(controller.signal.aborted||this.closed)return;
   entry=this.conversation.begin(r,VERIFICATION_PROMPT);
   answer=await this.kimi.recognize(r,controller.signal,reply=>this.conversation.event(entry,'reply',reply));
   if(controller.signal.aborted||this.now()>=r.expires*1000-1000){this.conversation.event(entry,'not_submitted');return;}
   await this.host.action('module_action',{module:'server-ops',name:'submit',data:{...data,answer}});
   this.conversation.event(entry,'submitted');
  }catch(error){
   const known=['kimi_auth','kimi_permission','kimi_quota','kimi_provider','kimi_network','kimi_response','kimi_cancelled','kimi_key_store','kimi_missing_key','server_ops_offline'];
   this.conversation.event(entry,'error',known.includes(error.message)?error.message:'operation_failed');
   // Transport errors and keys are never exposed; replies live only in session memory.
   if(claimed&&!this.closed&&this.now()<r.expires*1000){try{await action('auto_release');}catch{/* Expired or handled elsewhere remains authoritative. */}}
  }finally{answer='';}
 }
 close(){this.closed=true;this.active?.controller.abort();this.tried.clear();this.conversation.clear();}
}
module.exports={CaptchaAssistant};
