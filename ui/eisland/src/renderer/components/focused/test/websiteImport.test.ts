/* eIsland · GPL-3.0-or-later. */
import {expect,it,vi} from 'vitest';
import {importSessionFor,websiteInputFocus,publicError} from '../websiteImportSession';
const p={id:'feed-sample',name:'Example',endpoint:'https://example.org/notchshare/v1/',manual:true};
const setup=()=>({websiteChoose:vi.fn(async()=>({...p} as typeof p|null)),websiteConnect:vi.fn(async(_id:string,_manual:boolean)=>true),
  websiteRemove:vi.fn(async(_id:string)=>true),inputFocus:vi.fn(async(_value:boolean)=>true)});
function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {resolve,promise};}

it('holds the picker and a visible preview, survives a remount, and connects once with explicit consent',async()=>{
  const api=setup(),s=importSessionFor(api),first=s.subscribe(()=>{}),d=deferred<typeof p>();
  api.websiteChoose.mockReturnValueOnce(d.promise);
  const picking=s.choose();expect(api.inputFocus.mock.calls).toEqual([[true]]);
  first();await importSessionFor(api).choose();expect(api.websiteChoose).toHaveBeenCalledOnce();
  expect(api.inputFocus.mock.calls).toEqual([[true]]);
  const returned=s.subscribe(()=>{});d.resolve({...p,...{grant:'fixture-should-not-be-retained',token:'not-retained'}});await picking;
  expect(s.snapshot().preview).toEqual(p);expect(s.snapshot().manual).toBe(false);expect(api.websiteConnect).not.toHaveBeenCalled();
  websiteInputFocus(api,'input',true);websiteInputFocus(api,'input',false);expect(api.inputFocus).toHaveBeenCalledTimes(1);
  s.consent('wrong',true);expect(s.snapshot().manual).toBe(false);
  s.consent(p.id,true);returned();expect(api.inputFocus).toHaveBeenLastCalledWith(false);
  const off=s.subscribe(()=>{});expect(s.snapshot().manual).toBe(true);
  const enrolling=deferred<boolean>();api.websiteConnect.mockReturnValueOnce(enrolling.promise);
  const connect=s.connect(p.id);await s.connect(p.id);s.cancel(p.id);expect(api.websiteConnect).toHaveBeenCalledExactlyOnceWith(p.id,true);
  off();enrolling.resolve(true);await connect;expect(s.snapshot()).toMatchObject({preview:null,manual:false,feedback:'connected'});
  expect(api.inputFocus).toHaveBeenLastCalledWith(false);
});
it('allows status-only even when manual was offered, and never escalates a status-only preview',async()=>{
  const api=setup(),s=importSessionFor(api);await s.choose();await s.connect(p.id);
  api.websiteChoose.mockResolvedValueOnce({...p,manual:false});await s.choose();s.consent(p.id,true);await s.connect(p.id);
  expect(api.websiteConnect.mock.calls).toEqual([[p.id,false],[p.id,false]]);
});
it('cancels locally and fails closed on a missing bridge, unsafe endpoint, expired link or invalid removal',async()=>{
  const api=setup(),s=importSessionFor(api);
  api.websiteChoose.mockResolvedValueOnce(null);await s.choose();expect(s.snapshot().preview).toBeNull();
  api.websiteChoose.mockResolvedValueOnce({...p,endpoint:'https://name:secret@example.org/'});await s.choose();
  expect(s.snapshot()).toMatchObject({preview:null,feedback:'chooseFailed'});await s.connect(p.id);expect(api.websiteConnect).not.toHaveBeenCalled();
  await s.choose();s.consent(p.id,true);s.cancel(p.id);await s.connect(p.id);expect(api.websiteConnect).not.toHaveBeenCalled();
  await s.choose();api.websiteConnect.mockRejectedValueOnce(Error("Error invoking remote method 'candidate:website-connect': Error: 授权已过期。"));
  await s.connect(p.id);expect(s.snapshot()).toMatchObject({preview:p,manual:false,message:'授权已过期。',feedback:'connectFailed'});
  s.cancel(p.id);await s.remove('paired-server');expect(api.websiteRemove).not.toHaveBeenCalled();
  await s.remove('feed-sample');expect(api.websiteRemove).toHaveBeenCalledExactlyOnceWith('feed-sample');
  const old=importSessionFor({});await old.choose();expect(old.snapshot().feedback).toBe('unavailable');
  expect(publicError(Error('失败 https://private.example/?token=secret'))).toBe('');
});
