'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {createFiles} = require('../ui/app/island-studio/live-files.cjs');
const {Receive} = require('../ui/app/receive.cjs');

const peer = 'a'.repeat(64);
const task = n => n.toString(16).padStart(32, '0');
const input = path.resolve('private', '报价.xlsx');
const output = path.resolve('secret', 'save');
const transfer = (n, state = 'offered', extras = {}) => ({
  id:task(n), peer, names:['报价.xlsx'], direction:'receive', state,
  done:0, total:40, updated:n, ...extras
});

function setup() {
  const calls = [], opened = [], holds = [];
  const state = {peers:[{id:peer, name:'UOS', online:true, addr:'private'}],
    transfers:[transfer(1)], pairs:[{code:'secret'}]};
  const core = {
    async call(action, fields) {
      calls.push({action, fields});
      if (action === 'status') return state;
      if (action === 'send') return {id:task(2), unrelated:'secret'};
      if (action === 'decide') return {ok:true};
      assert.fail('unexpected action');
    }
  };
  const dialog = {showOpenDialog:async () => ({filePaths:[output]})};
  const shell = {openPath:async p => { opened.push(p); return ''; }};
  const receive = new Receive({core, dialog, shell, window:()=>null, hold:v=>holds.push(v)});
  const stage = paths => ({
    id:'desktop-selection',
    files:paths.map((file,i)=>({name:path.basename(file), size:i ? 0 : 40, folder:!!i}))
  });
  return {core, receive, dialog, calls, opened, holds, state, files:createFiles({core,stage,receive})};
}

test('only exposes display metadata, prioritizes offers and retains active tasks plus three recent results', () => {
  const {files,state} = setup();
  state.transfers = [
    transfer(2,'transferring',{direction:'send', names:['secret/a.txt'], done:12, item_count:17}),
    transfer(1,'offered',{destination:output, error:'secret'}),
    transfer(3,'retrying',{done:49}), transfer(4,'verifying',{done:-2}),
    transfer(5,'preparing'), transfer(6,'offered',{direction:'send'}),
    transfer(7,'completed'), transfer(8,'failed'), transfer(9,'cancelled'),
    transfer(10,'declined'), transfer(11,'completed',{total:0, destination:output}),
    transfer(12,'offered',{names:['secret\\a\u202etxt'], total:0}),
    null, transfer(13,'secret'), transfer(14,'offered',{id:'bad'})
  ];
  const original = structuredClone(state);
  const result = files.snapshot(state);
  assert.deepEqual(result.peers,[{id:peer,name:'UOS',online:true}]);
  assert.deepEqual(result.transfers.map(t=>t.id),[12,1,6,5,4,3,2,11,10,9].map(task));
  assert.deepEqual(result.transfers[6], {id:task(2), peer:'UOS', name:'a.txt', count:17,
    bytes:40, progress:30, direction:'send', state:'transferring'});
  assert.deepEqual(result.transfers.map(t=>t.progress),[0,0,0,0,0,100,30,100,0,0]);
  assert.equal(result.transfers[0].name,'atxt');
  assert.doesNotMatch(JSON.stringify(result),/secret|private|destination|error|addr|pairs/);
  assert.deepEqual(state,original);
  assert.deepEqual(files.snapshot(null),{peers:[], transfers:[]});
});

test('only the latest Studio selection is eligible and the first send consumes it once', async () => {
  const {files,calls} = setup();
  const old = files.stage([input]);
  const paths = [input, path.resolve('private','附件')];
  const batch = files.stage(paths);
  const expected = [...paths];
  paths[0] = output;
  assert.deepEqual(batch,{id:batch.id,name:'报价.xlsx',count:2,bytes:40,folder:true});
  assert.notEqual(batch.id,'desktop-selection');
  for (const id of [old.id,'desktop-selection',{},null]) await assert.rejects(files.send(id,peer),/selection_expired/);
  assert.equal(calls.length,0);
  const first = files.send(batch.id,peer);
  await assert.rejects(files.send(batch.id,peer),/selection_expired/);
  assert.deepEqual(await first,{id:task(2)});
  await assert.rejects(files.send(batch.id,peer),/selection_expired/);
  assert.deepEqual(calls.filter(c=>c.action==='send'),[{action:'send',fields:{peer,paths:expected}}]);
});

test('checks current peers, invalidates a replaced selection during status and never retries an ambiguous send', async () => {
  const {files,core,state,calls} = setup();
  const {id} = files.stage([input]);
  await assert.rejects(files.send(id,'bad'),/not_authorized/);
  await assert.rejects(files.send(id,'b'.repeat(64)),/not_authorized/);
  state.peers[0].online = false;
  await assert.rejects(files.send(id,peer),/peer_offline/);
  state.peers[0].online = true;
  const obsolete = files.send(id,peer);
  const next = files.stage([output]);
  await assert.rejects(obsolete,/selection_expired/);
  assert.equal(calls.some(c=>c.action==='send'),false);
  const call = core.call;
  core.call = async (...args) => {
    if (args[0]==='send') throw Error('core_timeout');
    return call(...args);
  };
  await assert.rejects(files.send(next.id,peer),/core_timeout/);
  await assert.rejects(files.send(next.id,peer),/selection_expired/);
});

test('expires an unused selection without sending paths to the core', async t => {
  const {files,calls} = setup();
  const now = Date.now();
  const {id} = files.stage([input]);
  t.mock.method(Date, 'now', () => now + 3601000);
  await assert.rejects(files.send(id,peer),/selection_expired/);
  assert.equal(calls.length,0);
});

test('rejects invalid selections without leaking filesystem errors', () => {
  const {files} = setup();
  for (const paths of [[],null,Array(65).fill(input)]) assert.throws(()=>files.stage(paths),/too_many_files/);
  for (const paths of [[0],['x'],[input+'\0'],Array(1)]) assert.throws(()=>files.stage(paths),/invalid_selection/);
  const limited = createFiles({stage:()=>{throw Error('ENOENT secret');}});
  assert.throws(()=>limited.stage([input]),{message:'invalid_selection'});
});

test('uses the existing receive dialog, honors cancellation and rejects competing decisions', async () => {
  const {files,dialog,calls,holds,receive} = setup();
  const id = task(1);
  const choose = dialog.showOpenDialog;
  dialog.showOpenDialog = async () => ({canceled:true});
  assert.deepEqual(await files.decide(id,true),{cancelled:true});
  receive.choosing.add(id);
  await assert.rejects(files.decide(id,false),/receive_choosing/);
  receive.choosing.clear();
  dialog.showOpenDialog = choose;
  const accepting = files.decide(id,true);
  await assert.rejects(files.decide(id,false),/receive_choosing/);
  assert.deepEqual(await accepting,{accepted:true});
  assert.deepEqual(holds,[true,false,true,false]);
  assert.deepEqual(calls.filter(c=>c.action==='decide'),
    [{action:'decide',fields:{id,accept:true,destination:output}}]);
});

test('decline is limited to real incoming offers and opening uses only a completed receive path', async () => {
  const {files,calls,state,opened} = setup();
  const id = task(1);
  state.transfers.push(transfer(2,'offered',{direction:'send'}),transfer(3,'completed',{destination:output}));
  for (const wrong of [task(2),task(3),task(4),input,null])
    await assert.rejects(files.decide(wrong,false),/invalid_task_state/);
  await assert.rejects(files.decide(id,'false'),/invalid_task_state/);
  state.peers = [];
  await assert.rejects(files.decide(id,true),/not_authorized/);
  assert.deepEqual(await files.decide(id,false),{accepted:false});
  assert.deepEqual(calls.filter(c=>c.action==='decide'),[{action:'decide',fields:{id,accept:false}}]);
  for (const wrong of [id,task(2),output]) await assert.rejects(files.open(wrong),/task_missing/);
  assert.equal(await files.open(task(3)),true);
  assert.deepEqual(opened,[output]);
});
