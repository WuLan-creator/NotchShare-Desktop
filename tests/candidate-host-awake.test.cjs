'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {HostAwake}=require('../ui/app/host-awake.cjs');
function setup(platform='win32'){
  let battery=false,next=0,fail=false;const held=new Set(),types=[],stopped=[];
  const blocker={start:type=>{if(fail)throw new Error('native error');types.push(type);held.add(++next);return next;},isStarted:id=>held.has(id),stop:id=>{held.delete(id);stopped.push(id);}};
  const guard=new HostAwake({platform,powerSaveBlocker:blocker,powerMonitor:{isOnBatteryPower:()=>battery}});
  return {guard,held,types,stopped,battery:value=>battery=value,fail:value=>fail=value};
}
test('host waits awake between remote sessions without keeping display lit',()=>{
  const s=setup();assert.equal(s.guard.update(false).active,false);
  for(let i=0;i<20;i++)assert(s.guard.update(true).active);
  assert.deepEqual(s.types,['prevent-app-suspension']);assert.equal(s.held.size,1);
  assert.equal(s.guard.update(false).active,false);assert.equal(s.held.size,0);
  assert(s.guard.update(true).active);s.guard.close();assert.equal(s.held.size,0);assert.equal(s.guard.update(true).active,false);
});
test('battery releases protection and AC restores it only for a ready host',()=>{
  const s=setup();s.guard.update(true);s.battery(true);assert.deepEqual(s.guard.update(true),{supported:true,active:false,on_battery:true,error:''});assert.equal(s.held.size,0);
  s.battery(false);assert(s.guard.update(true).active);s.guard.close();
  const linux=setup('linux');assert.equal(linux.guard.update(true).supported,false);assert.equal(linux.types.length,0);
});
test('lost requests recover and native failures are surfaced rather than claiming protection',()=>{
  const s=setup();s.fail(true);assert.equal(s.guard.update(true).error,'power_keepawake_failed');assert.equal(s.guard.state.active,false);
  s.fail(false);assert(s.guard.update(true).active);s.held.clear();assert(s.guard.update(true).active);assert.equal(s.types.length,2);s.guard.close();
  const guard=new HostAwake({powerSaveBlocker:{},powerMonitor:{isOnBatteryPower:()=>{throw new Error('query failed');}},platform:'win32'});assert.equal(guard.update(true).error,'power_keepawake_failed');
});
