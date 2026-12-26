'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const invite=require('../ui/app/site-invitation.cjs');
const endpoint='https://example.org/notchshare/v2/';
const body={schema:'notchshare.connect.v2',endpoint,code:'sample_1234'};
function file(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'notch-pairing-'));
  const name=path.join(dir,'connect.notchshare');
  t.after(()=>{fs.unlinkSync(name);fs.rmdirSync(dir);});
  fs.writeFileSync(name,JSON.stringify(body));return name;
}
test('only local bounded JSON with a valid production endpoint can be imported',t=>{
  const name=file(t);assert.deepEqual(invite.read(name),{endpoint,code:body.code});
  for(const endpoint of ['http://localhost/notchshare/v2/','https://example.org:8080/notchshare/v2/',
      'https://user@example.org/notchshare/v2/','https://example.org/notchshare/v2/?code=private']){
    fs.writeFileSync(name,JSON.stringify({...body,endpoint}));assert.throws(()=>invite.read(name));
  }
  fs.writeFileSync(name,'X'.repeat(4097));assert.throws(()=>invite.read(name));
  for(const path of ['relative.notchshare','\\\\server\\a.notchshare','//host/file.notchshare',name+'.exe'])
    assert.equal(invite.validFile(path),false);
});
test('cancel does not enroll, permissions are explicit, a rejected preview is discarded',async t=>{
  const name=file(t),answers=[0,1,0,2,1],previews=new Map(),granted=[];
  let saved=0,locked=false,opened=false;
  const x=invite.bind({locked:()=>locked,open:()=>opened=true,app:{getLocale:()=>'en-US'},
   dialog:{showOpenDialog:async()=>({filePaths:[name]}),showMessageBox:async o=>{
     assert.ok(!o.detail.includes(body.code));return {response:answers.shift()};
   }},center:{previews,preview:async({canAct})=>{granted.push(canAct);previews.set('id',1);
     return {id:'id',status:[],name:'QA',canAct};},save:()=>saved++}});
  t.after(x.close);
  assert.equal(await x.connect(),false);assert.deepEqual(granted,[]);
  assert.equal(await x.connect(),false);assert.equal(previews.size,0);
  assert.equal(await x.connect(),true);assert.deepEqual(granted,[false,true]);assert.equal(saved,1);assert.ok(opened);
  locked=true;await assert.rejects(x.connect(),/site_busy/);
});
