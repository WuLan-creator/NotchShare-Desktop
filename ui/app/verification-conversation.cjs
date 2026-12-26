'use strict';
// Private, bounded session memory. Never attached to status, diagnostics or a file.
class VerificationConversation {
 constructor({now=()=>Date.now(),changed=()=>{}}={}){Object.assign(this,{now,changed});this.entries=[];this.version=0;this.sequence=0;}
 notify(){this.changed(++this.version);}
 prune(){
  const before=this.entries.length;
  this.entries=this.entries.filter(e=>this.now()-e.sentAt<3600000);
  let bytes=this.entries.reduce((n,e)=>n+e.image_base64.length,0);
  while(this.entries.length>12||bytes>1024*1024)bytes-=this.entries.shift().image_base64.length;
  if(before!==this.entries.length)this.notify();
 }
 begin(r,prompt){
  const e={key:String(++this.sequence),server:r.server,id:r.id,revision:r.revision,job:r.job_name,attempt:Math.min(2,(r.auto_attempts||0)+1),sentAt:this.now(),expires:r.expires,image_mime:r.image_mime,image_base64:r.image_base64,prompt,events:[]};
  this.entries.push(e);this.prune();this.event(e.key,'recognizing');return e.key;
 }
 event(key,kind,text=''){
  const e=this.entries.find(e=>e.key===key);if(!e)return;
  if(e.events.some(v=>v.kind===kind))return;
  e.events.push({kind,at:this.now(),text:text.slice(0,8192),truncated:text.length>8192});
  this.notify();
 }
 update(view){
  this.prune();
  const before=this.entries.length;
  this.entries=this.entries.filter(e=>view?.enabled&&view.servers.some(s=>s.id===e.server&&s.allowed));
  if(before!==this.entries.length)this.notify();
  for(const e of this.entries){
   if(e.events.some(v=>['accepted','rejected','expired','cancelled','handled_elsewhere'].includes(v.kind)))continue;
   const r=view.requests.find(r=>r.server===e.server&&r.id===e.id&&r.revision===e.revision);
   if(r&&['accepted','rejected','expired','cancelled','handled_elsewhere'].includes(r.state))this.event(e.key,r.state);
   else if(e.events.some(v=>v.kind==='submitted')&&r?.state==='verifying')this.event(e.key,'verifying');
   else if(this.now()>=e.expires*1000)this.event(e.key,e.events.some(v=>v.kind==='submitted')?'result_unknown':'expired');
  }
 }
 read(){this.prune();return {version:this.version,entries:structuredClone(this.entries)};}
 clear(){this.entries=[];this.notify();return true;}
}
module.exports={VerificationConversation};
