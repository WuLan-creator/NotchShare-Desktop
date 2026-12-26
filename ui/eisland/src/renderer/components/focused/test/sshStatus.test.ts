/* eIsland · GPL-3.0-or-later. */
import {afterEach,expect,it,vi} from 'vitest';
import {normalizeFocusedPages,readFocusedLayout,PAGE_LAYOUT_KEY} from '../pageLayout';
import {SshSampler,sshError,POLL_MS,type Reading,type SshSample} from '../sshSampling';
const sample=(cpu:number):SshSample=>({at:Date.now(),cpu,memory:{used:512,total:1024},swap:{used:0,total:0},load:[0,1,2],uptime:86461,disks:[],processes:[]});
const ok=(cpu:number)=>({ok:true,result:sample(cpu)});
function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};}
afterEach(()=>vi.useRealTimers());
it('inserts Server after Website once, including after reordering or hiding either page',async()=>{
  const raw=['todo','aiChat','notchShare','websiteStatus','calculator','worldClock'].map((id,i)=>({id,visible:i<4}));
  let stored=raw;const api={storeRead:vi.fn(async()=>stored),storeCompareAndSwap:vi.fn(async(_k:string,_r:unknown,next:unknown)=>{stored=next as typeof raw;return 'updated' as const;})};
  const migrated=await readFocusedLayout(api);
  expect(migrated.filter(x=>x.visible).map(x=>x.id)).toEqual(['todo','aiChat','notchShare','websiteStatus','serverStatus']);
  expect(api.storeCompareAndSwap).toHaveBeenCalledWith(PAGE_LAYOUT_KEY,raw,migrated.slice(0,raw.length+1));
  expect(migrated.slice(-3)).toEqual(['toolbox','urlFavorites','wallpaperMarket'].map(id=>({id,visible:false})));
  const row=stored.splice(4,1)[0];row.visible=false;stored.unshift(row);
  expect(await readFocusedLayout(api)).toEqual(normalizeFocusedPages(stored));expect(api.storeCompareAndSwap).toHaveBeenCalledTimes(1);
  expect(normalizeFocusedPages(raw.map(r=>({...r,visible:r.id==='todo'}))).find(r=>r.id==='serverStatus')?.visible).toBe(false);
  expect(normalizeFocusedPages(null).filter(r=>r.visible)).toEqual([{id:'notchShare',visible:true}]);
});
it('reloads a concurrent edit instead of overwriting it',async()=>{
  const current=[{id:'serverStatus',visible:false},{id:'websiteStatus',visible:true}];
  const storeRead=vi.fn().mockResolvedValueOnce([{id:'websiteStatus',visible:true}]).mockResolvedValueOnce(current);
  const storeCompareAndSwap=vi.fn().mockResolvedValue('conflict');
  expect((await readFocusedLayout({storeRead,storeCompareAndSwap})).slice(0,2)).toEqual(current);
  expect(storeCompareAndSwap).toHaveBeenCalledTimes(1);
});
it('serializes host changes and ignores a prior host read after switching or leaving',async()=>{
  vi.useFakeTimers();
  const a=deferred<ReturnType<typeof ok>>(),c=deferred<ReturnType<typeof ok>>();
  const read=vi.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(c.promise),emitA=vi.fn(),emitB=vi.fn(),emitC=vi.fn();
  const sampler=new SshSampler({read});const offA=sampler.watch('A',null,emitA);
  sampler.refresh();expect(read.mock.calls).toEqual([['A']]);
  offA();const offB=sampler.watch('B',null,emitB);offB();const offC=sampler.watch('C',null,emitC);
  a.resolve(ok(11));await vi.advanceTimersByTimeAsync(0);
  expect(read.mock.calls).toEqual([['A'],['C']]);expect(emitA.mock.lastCall![0].sample).toBeNull();
  offC();const calls=emitC.mock.calls.length;c.resolve(ok(99));await vi.advanceTimersByTimeAsync(60000);
  expect(emitC).toHaveBeenCalledTimes(calls);expect(read).toHaveBeenCalledTimes(2);
});
it('uses the initial sample, clears failures, stops on a changed key and retries transient failures',async()=>{
  vi.useFakeTimers();const read=vi.fn().mockResolvedValueOnce({ok:false,error:'ssh_timeout'}).mockResolvedValueOnce(ok(44)).mockResolvedValueOnce({ok:false,error:'ssh_changed'});
  const states:Reading[]=[],sampler=new SshSampler({read}),seed=sample(12);
  const off=sampler.watch('A',seed,s=>states.push(s));
  expect(states.at(-1)?.sample).toBe(seed);await vi.advanceTimersByTimeAsync(POLL_MS-1);expect(read).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);expect(states.at(-1)).toEqual({sample:null,error:'ssh_timeout',checking:false});
  await vi.advanceTimersByTimeAsync(POLL_MS);expect(states.at(-1)?.sample?.cpu).toBe(44);expect(states.at(-1)?.error).toBe('');
  sampler.refresh();await vi.advanceTimersByTimeAsync(POLL_MS*5);expect(read).toHaveBeenCalledTimes(3);expect(states.at(-1)?.error).toBe('ssh_changed');
  off();expect(sshError('unexpected diagnostic')).toBe('ssh_unavailable');
});
