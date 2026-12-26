'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {SiteCenter} = require('../ui/app/site-center.cjs');
const {endpoint} = require('../ui/app/site-v2-transport.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'notch-site-v2-'));
  const storage = {isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=> 'gnome_libsecret',
    encryptString:s=>Buffer.from(s,'utf8').reverse(),decryptString:s=>Buffer.from(s).reverse().toString()};
  let now = Date.now(), locked = false, online = true, phase = 'error', secondPhase = 'ok', tag = '1';
  let pending = [], submitted = [], receipts = [], getStatus = 200, lastTag, options;
  const stamp = () => new Date(now).toISOString();
  const exchange = async (_base,route,req)=>{
    switch(route) {
      case 'enroll':
        return {status:200,data:{token:'test-token-0123456789',scopes:req.body.scopes}};
      case 'snapshot':
        lastTag=req.tag;
        return {status:getStatus,tag:'"'+tag+'"',data:{schema:'notchshare.site.v2',
          site:{name:'Example project'},observed_at:stamp(),ttl_seconds:120,
          status:[{id:'exporter',name:'Exporter',state:phase},
            {id:'search',name:'Search',state:secondPhase}],tasks:pending,receipts}};
      case 'action':
        submitted.push(req.body);
        return {status:202,data:{accepted:true}};
      default:throw Error('unexpected route');
    }
  };
  options={directory,storage,exchange,now:()=>now,locked:()=>locked,online:()=>online};
  const center=new SiteCenter(options);
  t.after(()=>{center.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {
    center,options,submitted,directory,set online(x){online=x;},set locked(x){locked=x;},
    set phase(x){phase=x;tag=String(Number(tag)+1);},set status(x){getStatus=x;},
    set secondPhase(x){secondPhase=x;tag=String(Number(tag)+1);},
    addTask(){pending=[{id:'task-1',revision:1,kind:'approval',title:'Sample approval',
      options:[{id:'approve',label:'Allow',style:'primary'},{id:'deny',label:'Deny',style:'danger',confirm:true}],
      expires_at:new Date(now+10000).toISOString()}];},
    resolve(request,state){receipts=[{request_id:request.request_id,task_id:request.task_id,revision:request.revision,state}];pending=[];},
    advance(ms){now+=ms;},get lastTag(){return lastTag;},
    async connect(canAct=true){
      const {id}=await center.preview({endpoint:'https://example.org/notchshare/v2/',code:'demo_123456',canAct});
      assert.equal(center.view().sources.length,0);
      center.save({id});
      await center.read(center.rows.get(id));
      return id;
    }
  };
}

test('only a configured development loopback endpoint accepts HTTP',()=>{
  assert.equal(endpoint('https://example.org/notchshare/v2/'),'https://example.org/notchshare/v2/');
  assert.equal(endpoint('http://127.0.0.1:8765/notchshare/v2/',true),'http://127.0.0.1:8765/notchshare/v2/');
  assert.throws(()=>endpoint('http://127.0.0.1:8765/notchshare/v2/'),/invalid_endpoint/);
  assert.throws(()=>endpoint('https://name@example.org/notchshare/v2/'),/invalid_endpoint/);
});

test('keeps one incident across 304, suppresses offline false alarms, and persists snoozing',async t=>{
  const f=fixture(t), id=await f.connect(), row=f.center.rows.get(id);
  const first=f.center.view().sources[0].notices[0];
  assert.equal(first.count,1);
  f.status=304;
  await f.center.read(row);
  assert.equal(f.lastTag,'"1"');
  assert.deepEqual(f.center.view().sources[0].notices,[first]);
  f.online=false;
  assert.equal(f.center.view().sources[0].availability,'unconfirmed');
  f.online=true;
  f.center.snooze({sourceId:id,noticeId:first.id});
  const latest=()=>f.center.view().sources[0];
  assert.ok(latest().notices[0].mutedUntil>Date.now());
  assert.throws(()=>f.center.snooze({sourceId:id}),/invalid_notice/);
  f.secondPhase='error';f.status=200;f.addTask();
  await f.center.read(row);
  assert.equal(latest().notices.find(item=>item.name==='Search').mutedUntil,0);
  assert.equal(latest().tasks.length,1);
  const restarted=new SiteCenter(f.options);
  assert.equal(restarted.view().sources[0].availability,'unconfirmed');
  await restarted.read(restarted.rows.get(id));
  assert.ok(restarted.view().sources[0].notices.find(item=>item.name==='Exporter').mutedUntil>Date.now());
  restarted.close();
  f.phase='ok';f.status=200;
  await f.center.read(row);
  assert.equal(latest().notices.find(item=>item.name==='Exporter').kind,'recovery');
  f.phase='error';
  await f.center.read(row);
  const reopened=latest().notices.find(item=>item.name==='Exporter');
  assert.notEqual(reopened.id,first.id);
  assert.equal(reopened.mutedUntil,0);
});

test('requires confirmation, waits for matching receipts, and clears local data on removal',async t=>{
  const f=fixture(t);
  f.addTask();
  const id=await f.connect();
  const fields={sourceId:id,taskId:'task-1',revision:1,option:'deny'};
  await assert.rejects(f.center.submit(fields),/confirmation_required/);
  f.locked=true;
  await assert.rejects(f.center.submit({...fields,confirmed:true}),/site_unavailable/);
  f.locked=false;
  assert.equal(await f.center.submit({...fields,confirmed:true}),true);
  assert.equal(f.center.view().sources[0].tasks[0].pending,true);
  assert.equal(f.center.view().sources[0].receipt,undefined);
  await assert.rejects(f.center.submit({...fields,confirmed:true}),/site_busy/);
  assert.equal(f.submitted.length,1);
  const rebooted=new SiteCenter(f.options);
  await rebooted.read(rebooted.rows.get(id));
  await assert.rejects(rebooted.submit({...fields,confirmed:true}),/site_busy/);
  rebooted.close();
  assert.match(f.submitted[0].request_id,/^[a-f0-9-]{36}$/);
  f.resolve(f.submitted[0],'accepted');
  await f.center.read(f.center.rows.get(id));
  assert.equal(f.center.view().sources[0].receipt.state,'accepted');
  assert.deepEqual(f.center.view().sources[0].tasks,[]);
  const disk=fs.readFileSync(path.join(f.directory,'site-v2.json'),'utf8');
  assert.ok(!disk.includes('test-token-0123456789')&&!disk.includes('Sample approval'));
  f.center.remove({sourceId:id});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.directory,'site-v2.json'),'utf8')).sources,[]);
});

test('read-only devices, expired tasks and revoked devices cannot submit',async t=>{
  const f=fixture(t);
  f.addTask();
  const id=await f.connect(false);
  const fields={sourceId:id,taskId:'task-1',revision:1,option:'approve'};
  assert.deepEqual(f.center.view().sources[0].tasks,[]);
  await assert.rejects(f.center.submit(fields),/site_unavailable/);
  f.center.remove({sourceId:id});
  const next=await f.connect();
  f.advance(10001);
  await assert.rejects(f.center.submit({...fields,sourceId:next}),/task_expired/);
  f.status=401;
  await f.center.read(f.center.rows.get(next));
  assert.equal(f.center.view().sources[0].availability,'auth');
  assert.deepEqual(f.center.view().sources[0].tasks,[]);
});
