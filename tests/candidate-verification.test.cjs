'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {CaptchaAssistant}=require('../ui/app/captcha-assistant.cjs');
const {VerificationConversation}=require('../ui/app/verification-conversation.cjs');
const image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1sAAAAASUVORK5CYII=';
function fixture(){
 let clock=100000;
 const r={server:'a',id:'c',job_name:'Test only',revision:1,expires:130,auto_allowed:true,auto_attempts:0,state:'pending',image_mime:'image/png',image_base64:image};
 const view={enabled:true,requests:[r],servers:[{id:'a',online:true,allowed:true}]},state={views:{'server-ops':view}},calls=[];
 const host={update:()=>{},action:async(_,f)=>{calls.push(f);if(f.name==='auto_claim'){assert(r.auto_attempts<2);r.auto_attempts++;}return true;}};
 const kimi={status:()=>({configured:true}),recognize:async(_,signal,reply)=>{reply('004283');return '004283';}};
 const ai=new CaptchaAssistant({host,kimi,now:()=>clock});
 return {ai,r,state,view,kimi,calls,advance:n=>clock+=n,run:async()=>{ai.update(state);await ai.pending;}};
}
test('conversation shows the sent image and real reply; submit and website acceptance are separate',async()=>{
 const f=fixture();try{
  await f.run();const e=f.ai.conversation.read().entries[0];
  assert.equal(e.image_base64,image);assert.equal(e.events.find(v=>v.kind==='reply').text,'004283');
  assert(e.events.some(v=>v.kind==='submitted'));assert(!e.events.some(v=>v.kind==='accepted'));
  f.r.state='accepted';f.ai.update(f.state);assert(f.ai.conversation.read().entries[0].events.some(v=>v.kind==='accepted'));
  assert.equal(f.calls.filter(c=>c.name==='submit').length,1);
 }finally{f.ai.close();}assert.equal(f.ai.conversation.read().entries.length,0);
});
test('invalid model reply is visible but never submitted; clearing history cannot reset two-attempt budget',async()=>{
 const f=fixture();f.kimi.recognize=async(_,signal,reply)=>{reply('UNKNOWN');throw Error('kimi_response');};
 try{
  await f.run();assert.equal(f.ai.conversation.read().entries[0].events.find(v=>v.kind==='reply').text,'UNKNOWN');
  assert(f.ai.conversation.read().entries[0].events.some(v=>v.text==='kimi_response'));
  f.ai.conversation.clear();await f.run();await f.run();assert.equal(f.calls.filter(c=>c.name==='auto_claim').length,2);
  assert.equal(f.calls.filter(c=>c.name==='submit').length,0);
 }finally{f.ai.close();}
});
test('expired late replies cannot submit and raw errors cannot leak into history',async()=>{
 const f=fixture();f.kimi.recognize=async(_,signal,reply)=>{f.advance(31000);reply('004283');return '004283';};
 try{
  await f.run();f.ai.update(f.state);assert(!f.calls.some(c=>c.name==='submit'));
  assert(f.ai.conversation.read().entries[0].events.some(v=>v.kind==='expired'));
  f.r.expires=200;f.r.revision++;f.kimi.recognize=async()=>{throw Error('SECRET-HTTP-BODY');};await f.run();
  assert(!JSON.stringify(f.ai.conversation.read()).includes('SECRET-HTTP-BODY'));
  f.view.servers[0].allowed=false;f.ai.update(f.state);assert.deepEqual(f.ai.conversation.read().entries,[]);
 }finally{f.ai.close();}
});
test('failed claim creates no pretend image send; read snapshots are private copies',async()=>{
 const f=fixture();f.ai.host.action=async()=>{throw Error('claim_denied');};
 try{await f.run();assert.deepEqual(f.ai.conversation.read().entries,[]);}finally{f.ai.close();}
 const c=new VerificationConversation();c.begin({...f.r,expires:Date.now()/1000+30},'prompt');
 c.read().entries[0].image_base64='changed';assert.equal(c.read().entries[0].image_base64,image);
});
test('automatic refresh is only the first rejection within an explicit original window; legacy and exhausted requests stay manual',async()=>{
 const f=fixture();try{
  Object.assign(f.r,{state:'rejected',auto_attempts:1});await f.run();assert.equal(f.calls.length,0);
  f.r.auto_refresh_allowed=true;await f.run();assert.deepEqual(f.calls.map(c=>c.name),['auto_refresh']);
  await f.run();assert.equal(f.calls.length,1);
  f.r.revision++;f.r.auto_attempts=2;await f.run();assert.equal(f.calls.length,1);
  f.r.auto_attempts=1;f.advance(31000);await f.run();assert.equal(f.calls.length,1);
  assert(!f.calls.some(c=>c.name==='refresh'));
 }finally{f.ai.close();}
});
test('history is bounded by age, record count and image budget; missing result is never success',()=>{
 let now=100000;const c=new VerificationConversation({now:()=>now});
 const r={server:'a',id:'c',job_name:'private',revision:1,expires:101,auto_attempts:0,image_base64:'A'.repeat(349528)};
 for(let i=0;i<30;i++){const key=c.begin(r,'prompt');c.event(key,'reply','x'.repeat(10000));c.event(key,'submitted');}
 const history=c.read();assert(history.entries.length<=3);assert.equal(history.entries[0].events.find(e=>e.kind==='reply').text.length,8192);
 assert(history.entries[0].events.find(e=>e.kind==='reply').truncated);
 now=102000;c.update({enabled:true,servers:[{id:'a',allowed:true}],requests:[]});
 assert(c.read().entries.every(e=>e.events.some(v=>v.kind==='result_unknown')));
 c.update({enabled:true,servers:[{id:'a',allowed:true}],requests:[{...r,state:'accepted'}]});
 assert(c.read().entries.every(e=>e.events.some(v=>v.kind==='accepted')));
 now+=3600000;assert.deepEqual(c.read().entries,[]);
});

const fs=require('node:fs'),{transformSync}=require('esbuild'),vm=require('node:vm');
const mod={exports:{}};
vm.runInNewContext(transformSync(fs.readFileSync('ui/eisland/src/renderer/components/focused/wheelIntent.ts','utf8'),{loader:'ts',format:'cjs'}).code,{module:mod,exports:mod.exports});
const {WheelIntent}=mod.exports;
const projection={exports:{}};
vm.runInNewContext(transformSync(fs.readFileSync('ui/eisland/src/renderer/components/focused/verificationMessages.ts','utf8'),{loader:'ts',format:'cjs'}).code,{module:projection,exports:projection.exports});
test('automatic messages reuse original chat shapes without mutating ordinary session identity or timestamps',()=>{
 const {manualSessionsFirst,verificationMessages,VERIFICATION_SESSION_ID}=projection.exports;
 const sessions=Object.freeze([Object.freeze({id:'newer',updatedAt:20}),Object.freeze({id:'last-used',updatedAt:10})]);
 const ordered=manualSessionsFirst(sessions,'last-used');assert.equal(ordered[0].id,'last-used');assert.equal(sessions[0].id,'newer');
 const f=fixture(),c=new VerificationConversation();const key=c.begin(f.r,'actual prompt');c.event(key,'reply','004283');c.event(key,'submitted');
 const messages=verificationMessages(c.read(),k=>k);
 assert.equal(messages[0].role,'user');assert.equal(messages[0].verificationImage.base64,image);
 assert(messages.some(m=>m.role==='assistant'&&m.content==='004283'));
 assert(!sessions.some(s=>s.id===VERIFICATION_SESSION_ID));assert.equal(sessions[1].updatedAt,10);
 assert.equal(verificationMessages({version:1,entries:[{...c.read().entries[0],image_mime:'image/svg+xml'}]},k=>k).length,0);
 f.ai.close();
});
test('touchpad momentum reaching a boundary stays in the current page',()=>{
 const w=new WheelIntent();
 w.content(0);
 for(const [delta,time] of [[100,60],[60,100],[30,160],[10,240],[4,360]])assert.equal(w.push(delta,time,false,false),false);
 assert(w.push(40,700,false,false));
 assert.equal(w.push(40,716,true,false),false);
});
test('two same-direction detents turn a long page, resetting on reversal or idle',()=>{
 const w=new WheelIntent();
 assert.equal(w.push(120,0,false,true),false);
 assert.equal(w.push(-120,100,false,true),false);
 assert.equal(w.push(-120,1100,false,true),false);
 assert(w.push(-120,1200,false,true));
 for(let t=1300;t<=3100;t+=150) {
   w.reset();
   assert.equal(w.push(120,t,true,true),false);
 }
 assert(w.push(120,3400,true,true));
});
