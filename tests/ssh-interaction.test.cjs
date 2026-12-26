'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {SshInteraction}=require('../ui/app/ssh-interaction.cjs');
function fixture(){
 const history=[],timers=new Set();
 const lock=new SshInteraction(x=>history.push(x),{schedule(fn,ms){assert.equal(ms,12000);timers.add(fn);return fn},cancel:fn=>timers.delete(fn)});
 return {lock,history,timers,expire(){for(const fn of timers){timers.delete(fn);fn()}}};
}
test('file picker, return time and overlapping fingerprint request keep a single hold',async()=>{
 const f=fixture();let release;
 const picker=f.lock.run(()=>new Promise(ok=>release=ok));
 assert.deepEqual(f.history,[true]);assert.equal(f.timers.size,0);
 release('chosen');assert.equal(await picker,'chosen');assert.equal(f.timers.size,1);
 const inspect=f.lock.run(()=>new Promise(ok=>release=ok));
 assert.equal(f.timers.size,0);
 await f.lock.run(()=>null);assert.equal(f.timers.size,0);release('fingerprint');await inspect;
 assert.equal(f.timers.size,1);assert.ok(f.history.every(Boolean));
 f.expire();assert.equal(f.history.at(-1),false);
});
test('cancel, error and shutdown cannot leave a stuck or resurrected window hold',async()=>{
 const f=fixture();await f.lock.run(()=>null);f.expire();assert.equal(f.history.at(-1),false);
 await assert.rejects(f.lock.run(()=>{throw Error('fail')}));f.expire();assert.equal(f.history.at(-1),false);
 let done;const waiting=f.lock.run(()=>new Promise(ok=>done=ok));f.lock.close();done();await waiting;
 assert.equal(f.timers.size,0);assert.equal(f.history.at(-1),false);
 await assert.rejects(f.lock.run(()=>{}),/ssh_unavailable/);
});
