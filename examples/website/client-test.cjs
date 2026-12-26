'use strict';
const assert=require('node:assert/strict'),path=require('node:path');
const {read}=require('../../ui/app/site-invitation.cjs');
const {SiteCenter}=require('../../ui/app/site-center.cjs');
const {exchange}=require('../../ui/app/site-v2-transport.cjs');
const [,,file,port]=process.argv;
const invite=read(file);
assert.equal(invite.endpoint,'https://example.org/notchshare/v2/');
const endpoint='http://127.0.0.1:'+port+'/notchshare/v2/';
const storage={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'gnome_libsecret',
  encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
const statuses=[];
const center=new SiteCenter({directory:path.dirname(file),localDemo:true,storage,exchange:async(...args)=>{
  const r=await exchange(...args);statuses.push(r.status);return r;
}});
(async()=>{
 const {id}=await center.preview({endpoint,code:invite.code,canAct:true});
 center.save({id});
 const row=center.rows.get(id),view=()=>center.view().sources[0];
 await center.read(row);await center.read(row);
 assert.equal(view().notices.length,1);
 assert.equal(view().notices[0].count,2);
 assert.equal(view().tasks.length,2);
 for(const kind of ['approval','text']){
   const task=view().tasks.find(v=>v.kind===kind);
   const req={sourceId:id,taskId:task.id,revision:task.revision};
   if(kind==='approval'){
     await assert.rejects(center.submit({...req,option:'allow'}),/confirmation_required/);
     await center.submit({...req,option:'allow',confirmed:true});
   }else await center.submit({...req,answer:'sample'});
   await center.read(row);
   assert.equal(view().receipt.state,'accepted');
 }
 assert.equal(view().tasks.length,0);
 assert.equal(statuses.filter(s=>s===202).length,2);
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>center.close());
