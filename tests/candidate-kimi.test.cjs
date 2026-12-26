'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {Kimi}=require('../ui/app/kimi.cjs');
function setup(fetch){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'notch-kimi-')),secret=crypto.randomBytes(32);
 const storage={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=> 'test_encrypted',encryptString(value){const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',secret,iv);const body=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),body]);},decryptString(value){const cipher=crypto.createDecipheriv('aes-256-gcm',secret,value.subarray(0,12));cipher.setAuthTag(value.subarray(12,28));return Buffer.concat([cipher.update(value.subarray(28)),cipher.final()]).toString();}};
 const kimi=new Kimi({directory:dir,storage,fetch});
 return {kimi,storage,cleanup(){kimi.close();fs.rmSync(dir,{recursive:true});}};
}
const key='private-kimi-test-credential',fields={id:'test-request',messages:[{role:'user',content:'hello'}]};
function stream(lines){return new Response(lines.map(x=>'data: '+(typeof x==='string'?x:JSON.stringify(x))+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});}
test('Kimi credentials survive reload encrypted and never appear in status or provider errors',async()=>{
 const s=setup(async()=>new Response(key,{status:401}));try{
  assert.equal(s.kimi.status().configured,false);s.kimi.save({key});const serialized=fs.readFileSync(s.kimi.file,'utf8');assert(!serialized.includes(key));assert(!JSON.stringify(s.kimi.status()).includes(key));
  const reloaded=new Kimi({directory:path.dirname(s.kimi.file),storage:s.storage,fetch:s.kimi.fetch});assert.equal(reloaded.credential().key,key);
  await assert.rejects(reloaded.test(),{message:'kimi_auth'});assert(!JSON.stringify(s.kimi.status()).includes(key));
  reloaded.save({key:'',region:'global',model:'kimi-for-coding'});assert.equal(reloaded.credential().key,key);assert.equal(reloaded.status().region,'global');
  reloaded.clear();assert.equal(reloaded.status().configured,false);assert(!fs.existsSync(s.kimi.file));
 }finally{s.cleanup();}
});
test('Kimi refuses plaintext or locked OS stores and invalid endpoints',()=>{
 const s=setup();try{for(const backend of ['basic_text','unknown']){s.storage.getSelectedStorageBackend=()=>backend;assert.throws(()=>s.kimi.save({key}),{message:'kimi_key_store'});assert(!fs.existsSync(s.kimi.file));}
  s.storage.getSelectedStorageBackend=()=> 'test_encrypted';assert.throws(()=>s.kimi.save({key,region:'https://attacker.invalid'}),{message:'kimi_config'});
  s.storage.isEncryptionAvailable=()=>false;assert.throws(()=>s.kimi.save({key}),{message:'kimi_key_store'});
 }finally{s.cleanup();}
});
test('Kimi streams split UTF-8 packets and reasoning using only the selected official endpoint',async()=>{
 const events=[],calls=[];const bytes=Buffer.from('data: '+JSON.stringify({choices:[{delta:{reasoning_content:'思考'}}]})+'\n\ndata: '+JSON.stringify({choices:[{delta:{content:'你好'}}]})+'\n\ndata: [DONE]\n\n');
 const s=setup(async(url,options)=>{calls.push({url,options});return new Response(new ReadableStream({start(c){for(let i=0;i<bytes.length;i+=3)c.enqueue(bytes.subarray(i,i+3));c.close();}}));});
 try{s.kimi.save({key,region:'global'});await s.kimi.chat(fields,e=>events.push(e));assert.equal(events.map(e=>e.text).join(''),'你好');assert.equal(events.map(e=>e.reasoning).join(''),'思考');assert.equal(calls[0].url,'https://api.kimi.ai/coding/v1/chat/completions');assert.equal(calls[0].options.redirect,'error');assert.equal(calls[0].options.headers.Authorization,'Bearer '+key);assert.equal(calls[0].options.headers['User-Agent'],'NotchShare/31');assert(!calls[0].options.body.includes(key));assert.equal(s.kimi.active.size,0);
 }finally{s.cleanup();}
});
for(const [status,expected] of [[401,'kimi_auth'],[403,'kimi_permission'],[429,'kimi_quota'],[503,'kimi_provider']])test('Kimi sanitizes provider HTTP '+status,async()=>{const s=setup(async()=>new Response('secret upstream '+key,{status}));try{s.kimi.save({key});await assert.rejects(s.kimi.chat(fields,()=>{}),{message:expected});assert.equal(s.kimi.active.size,0);}finally{s.cleanup();}});
test('Kimi distinguishes truncated streams, malformed responses and context limits',async()=>{
 for(const [response,error] of [[()=>stream([{choices:[{delta:{content:'partial'}}]}]),'kimi_interrupted'],[()=>stream(['bad-json']),'kimi_response'],[()=>stream([{choices:[{finish_reason:'length'}]}]),'kimi_context']]){
  const s=setup(async()=>response());try{s.kimi.save({key});await assert.rejects(s.kimi.chat(fields,()=>{}),{message:error});assert.equal(s.kimi.active.size,0);}finally{s.cleanup();}
 }
});
test('Kimi stop aborts the live request and allows a subsequent request',async()=>{
 let started;const ready=new Promise(r=>started=r);const s=setup((url,{signal})=>new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(Error(key)),{once:true});started();}));
 try{s.kimi.save({key});const request=s.kimi.chat(fields,()=>{});await ready;s.kimi.abort(fields.id);await assert.rejects(request,{message:'kimi_cancelled'});assert.equal(s.kimi.active.size,0);
  s.kimi.fetch=async()=>stream(['[DONE]']);await s.kimi.chat(fields,()=>{});
 }finally{s.cleanup();}
});
test('Kimi validates model discovery and refuses oversized or invalid conversations before networking',async()=>{
 let calls=0;const s=setup(async()=>{calls++;return Response.json({data:[{id:'kimi-for-coding'}]});});try{
  s.kimi.save({key});assert.equal((await s.kimi.test()).connected,true);const before=calls;
  await assert.rejects(s.kimi.chat({...fields,messages:[{role:'tool',content:'bad'}]},()=>{}),{message:'kimi_context'});
  await assert.rejects(s.kimi.chat({...fields,messages:[{role:'user',content:'x'.repeat(1024*1024+1)}]},()=>{}),{message:'kimi_context'});assert.equal(calls,before);
  s.kimi.save({key:'',model:'unavailable-model'});await assert.rejects(s.kimi.test(),{message:'kimi_model'});
 }finally{s.cleanup();}
});

test('owned image recognition preserves leading zeroes, validates numeric output and uses no chat history',async()=>{
 let body;const s=setup(async(url,options)=>{body=JSON.parse(options.body);return Response.json({choices:[{message:{content:'004283'}}]});});
 try{s.kimi.save({key});assert.equal(await s.kimi.recognize({image_mime:'image/png',image_base64:'AAAA',expires:Date.now()/1000+30}),'004283');assert.equal(body.messages[0].content[1].image_url.url,'data:image/png;base64,AAAA');assert.equal(s.kimi.active.size,0);
 const replies=[];s.kimi.fetch=async()=>Response.json({choices:[{message:{content:'not digits',reasoning_content:'PRIVATE-REASONING'}}]});await assert.rejects(s.kimi.recognize({image_mime:'image/png',image_base64:'AAAA',expires:Date.now()/1000+30},undefined,reply=>replies.push(reply)),/kimi_response/);assert.deepEqual(replies,['not digits']);
 await assert.rejects(s.kimi.recognize({image_mime:'image/png',image_base64:'AAAA',expires:Date.now()/1000-1}),/kimi_cancelled/);
 }finally{s.cleanup();}
});
