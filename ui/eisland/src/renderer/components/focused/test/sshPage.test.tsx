/* eIsland · GPL-3.0-or-later. */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {ReactNode} from 'react';
import {elements,findElement,hookMocks,invoke,textContent} from '../../test/elementHarness';
import {lifecycleHooks,renderWithHooks,resetLifecycle,runEffects,unmountHooks} from '../../components/test/contentLifecycleHarness';
import {SshSetup} from '../SshSetup';
import {SshHostsPage,SshMeasurements,SshReading} from '../SshStatusPage';
import {sshSessionFor,TICKET_MS} from '../sshSetupSession';
import {STALE_MS,type SshApi,type SshSample} from '../sshSampling';
vi.mock('react',async load=>({...await load<typeof import('react')>(),...hookMocks,...lifecycleHooks,
  useSyncExternalStore:(subscribe:(cb:()=>void)=>()=>void,get:()=>unknown)=>{
    lifecycleHooks.useEffect(()=>subscribe(()=>{}),[subscribe]);return get();
  }}));
vi.mock('react-i18next',()=>({useTranslation:()=>({i18n:{language:'en-US'},t:(k:string,v?:Record<string,unknown>)=>[k,...Object.values(v||{})].join(' ')})}));
const sample:SshSample={at:Date.now(),cpu:31,memory:{used:512,total:1024},swap:{used:0,total:0},load:[1,2,3],uptime:86461,
  disks:[{mount:'/data',used:1024,total:2048}],processes:[{pid:123,name:'worker',cpu:123.4,memory:4096}]};
const seed={id:'1',host:'test.invalid',port:22,user:'viewer'};
const yes=<T,>(result:T)=>({ok:true,result});
function fixture(){return {view:vi.fn(async()=>yes({hosts:[seed]})),chooseKey:vi.fn(async()=>yes<{keyRef:string;label:string}|null>({keyRef:'opaque',label:'test-key'})),
  inspect:vi.fn(async()=>yes({ticket:'ticket',algorithm:'ed25519',fingerprint:'SHA256:abc'})),connect:vi.fn(async()=>yes({id:'new',sample})),
  read:vi.fn(async()=>yes(sample)),remove:vi.fn(async()=>yes(true))} satisfies SshApi;}
const tagged=(tree:ReactNode,k:string)=>findElement(tree,e=>'data-ssh-'+k in e.props);
const has=(tree:ReactNode,k:string)=>elements(tree).some(e=>'data-ssh-'+k in e.props);
const click=(tree:ReactNode,k:string)=>invoke(tagged(tree,k),'onClick');
const change=(tree:ReactNode,k:string,value:string)=>invoke(tagged(tree,k),'onChange',{target:{value}});
const render=(f:()=>ReactNode)=>{const tree=renderWithHooks(f);runEffects();return tree;};
beforeEach(resetLifecycle);
afterEach(()=>{unmountHooks();vi.useRealTimers();vi.unstubAllGlobals();});
it('inspects the entered address, port, user and transient key, and connects only after explicit fingerprint trust',async()=>{
  const api=fixture(),session=sshSessionFor(api),form=()=>render(()=>SshSetup({session}));
  expect(tagged(form(),'inspect').props.disabled).toBe(true);
  change(form(),'host','test.invalid');change(form(),'port','2222');change(form(),'user','viewer');
  api.chooseKey.mockResolvedValueOnce(yes(null));await click(form(),'key');expect(tagged(form(),'inspect').props.disabled).toBe(true);
  await click(form(),'key');await click(form(),'inspect');
  expect(api.inspect).toHaveBeenCalledWith({host:'test.invalid',port:2222,user:'viewer',keyRef:'opaque'});
  expect(textContent(tagged(form(),'fingerprint'))).toBe('SHA256:abc');expect(api.connect).not.toHaveBeenCalled();
  await click(form(),'cancel-trust');expect(has(form(),'trust')).toBe(false);
  await click(form(),'inspect');change(form(),'port','2022');expect(has(form(),'trust')).toBe(false);
  await click(form(),'inspect');await click(form(),'trust');expect(api.connect).toHaveBeenCalledWith('ticket');
  expect(session.snapshot()).toMatchObject({selected:'new',seed:sample,hosts:[{host:'test.invalid',port:2022,user:'viewer',id:'new'}]});
});
it.each([
  ['ssh_negotiation','ssh_negotiation'],['ssh_refused','ssh_refused'],['ssh_dns','ssh_dns'],
  ['unrecognized backend detail','ssh_unavailable'],
])('shows the sanitized inspect failure %s and retains the draft for manual retry',async(error,expected)=>{
  const api=fixture(),session=sshSessionFor(api),form=()=>render(()=>SshSetup({session}));
  session.add();change(form(),'host','test.invalid');change(form(),'port','2200');change(form(),'user','viewer');
  await click(form(),'key');
  const reply={ok:false,error,result:{ticket:'',fingerprint:'',algorithm:''}};
  api.inspect.mockResolvedValueOnce(reply);await click(form(),'inspect');
  unmountHooks();resetLifecycle();
  const tree=form(),alert=tagged(tree,'error');
  expect(alert.props['data-ssh-error']).toBe(expected);expect(textContent(alert)).toBe('sshStatus.errors.'+expected);
  expect(session.snapshot()).toMatchObject({adding:true,draft:{host:'test.invalid',port:'2200',user:'viewer',
    key:{keyRef:'opaque',label:'test-key'},pending:null,review:null}});
  expect(has(tree,'trust')).toBe(false);expect(tagged(tree,'inspect').props.disabled).toBe(false);
  expect(api.inspect).toHaveBeenCalledTimes(1);await click(tree,'inspect');
  expect(api.inspect.mock.calls[1]).toEqual(api.inspect.mock.calls[0]);expect(api.chooseKey).toHaveBeenCalledTimes(1);
  expect(has(form(),'error')).toBe(false);expect(has(form(),'trust')).toBe(true);expect(api.connect).not.toHaveBeenCalled();
  session.discard();
});
it('pastes a destination, permits separate edits, and rejects options without using an old trust ticket',async()=>{
  const api=fixture(),form=()=>render(()=>SshSetup({session:sshSessionFor(api)}));
  const paste=(value:string)=>{
    const field=tagged(form(),'host'),old=String(field.props.value);
    const event={clipboardData:{getData:(type:string)=>type==='text/plain'?value:''},preventDefault:vi.fn(),currentTarget:{value:old,selectionStart:0,selectionEnd:old.length}};
    invoke(field,'onPaste',event);expect(event.preventDefault).toHaveBeenCalledOnce();
  };
  expect(tagged(form(),'host').props.value).toBe('');expect(tagged(form(),'user').props.value).toBe('');
  expect(has(form(),'address-hint')).toBe(true);
  paste('ssh://server.example:2200');expect(tagged(form(),'user').props.value).toBe('');
  expect(tagged(form(),'host').props.value).toBe('server.example');expect(tagged(form(),'port').props.value).toBe('2200');
  change(form(),'user','owner');paste('[2001:db8::7]:2223');
  expect(tagged(form(),'user').props.value).toBe('owner');expect(tagged(form(),'port').props.value).toBe('2223');
  paste('server.example:2224');expect(tagged(form(),'host').props.value).toBe('server.example');expect(tagged(form(),'user').props.value).toBe('owner');
  paste('ssh://viewer@[2001:db8::1]:2222');
  expect(tagged(form(),'host').props.value).toBe('[2001:db8::1]');expect(tagged(form(),'port').props.value).toBe('2222');
  expect(tagged(form(),'user').props.value).toBe('viewer');expect(api.inspect).not.toHaveBeenCalled();expect(api.connect).not.toHaveBeenCalled();
  change(form(),'user','operator');change(form(),'port','2200');await click(form(),'key');await click(form(),'inspect');
  expect(api.inspect).toHaveBeenLastCalledWith({host:'[2001:db8::1]',user:'operator',port:2200,keyRef:'opaque'});
  paste('ssh operator@server.example -o BatchMode=yes');expect(has(form(),'trust')).toBe(false);
  expect(tagged(form(),'error').props['data-ssh-error']).toBe('ssh_address');expect(tagged(form(),'inspect').props.disabled).toBe(true);
  await click(form(),'inspect');expect(api.inspect).toHaveBeenCalledTimes(1);
  paste('newuser@server.example');expect(tagged(form(),'port').props.value).toBe('2200');expect(has(form(),'error')).toBe(false);
  paste('ssh newuser@server.example -p 2222');expect(tagged(form(),'port').props.value).toBe('2222');
  paste('[::1]');expect(tagged(form(),'user').props.value).toBe('newuser');await click(form(),'inspect');
  expect(api.inspect).toHaveBeenLastCalledWith({host:'[::1]',user:'newuser',port:2222,keyRef:'opaque'});expect(api.connect).not.toHaveBeenCalled();
});
it('late inspection cannot connect or save after the form unmounts',async()=>{
  const api=fixture(),session=sshSessionFor(api),form=()=>render(()=>SshSetup({session}));
  change(form(),'host','test.invalid');change(form(),'user','viewer');await click(form(),'key');
  let finish!:()=>void;
  api.inspect.mockImplementationOnce(()=>new Promise(r=>{finish=()=>r(yes({ticket:'x',algorithm:'a',fingerprint:'f'}));}));
  const job=click(form(),'inspect');unmountHooks();finish();await job;
  expect(api.connect).not.toHaveBeenCalled();
  resetLifecycle();expect(textContent(tagged(form(),'fingerprint'))).toBe('f');
});
it('shows byte units, load intervals, lifetime CPU, RSS and no-swap without treating zero as absent',()=>{
  const tree=render(()=>SshMeasurements({sample}));const content=textContent(tree);
  for(const text of ['31%','512 B','1 KiB','noSwap','1 / 2 / 3','sshStatus.duration 1 0 1','/data','2 KiB','123.4%','4 KiB','lifetimeCpu','rss'])expect(content).toContain(text);
});
it('expires a displayed sample even while the next read is pending',async()=>{
  vi.useFakeTimers();vi.setSystemTime(sample.at);
  const api=fixture();api.read.mockImplementation(()=>new Promise(()=>{}));
  const reading=()=>render(()=>SshReading({api,id:'1',seed:sample}));
  expect(elements(reading()).some(e=>e.type===SshMeasurements)).toBe(true);
  await vi.advanceTimersByTimeAsync(STALE_MS);const old=reading();
  expect(has(old,'stale')).toBe(true);expect(elements(old).some(e=>e.type===SshMeasurements)).toBe(false);
});
it('loads existing hosts, switches selection and requires confirmation before removal',async()=>{
  const api=fixture();api.view.mockResolvedValueOnce(yes({hosts:[seed,{...seed,id:'2',host:'second.invalid'}]}));
  const page=()=>render(()=>SshHostsPage({api}));
  page();await sshSessionFor(api).load();expect(tagged(page(),'host-select').props.value).toBe('1');
  change(page(),'host-select','2');expect(tagged(page(),'host-select').props.value).toBe('2');
  click(page(),'remove');expect(api.remove).not.toHaveBeenCalled();await click(page(),'confirm-remove');
  await Promise.resolve();expect(api.remove).toHaveBeenCalledWith('2');expect(tagged(page(),'host-select').props.value).toBe('1');
});

it('renders the preloaded host sample on entry while the fresh view is pending',async()=>{
  const api=fixture(),session=sshSessionFor(api);
  api.view.mockResolvedValueOnce(yes({hosts:[{...seed,sample}]}));
  await session.load();
  api.view.mockImplementationOnce(()=>new Promise(()=>{}));
  const page=render(()=>SshHostsPage({api}));
  expect(elements(page).find(e=>e.type===SshReading)?.props.seed).toBe(sample);
  expect(textContent(page)).not.toContain('sshStatus.loading');
  expect(api.read).not.toHaveBeenCalled();
});

it('restores Add for a second host, including an unfinished picker, and selects the host saved while away',async()=>{
  const api=fixture(),session=sshSessionFor(api);
  const page=()=>render(()=>SshHostsPage({api})), form=()=>render(()=>SshSetup({session}));
  function leave(){unmountHooks();resetLifecycle();}
  page();await session.load();click(page(),'add');leave();
  page();await session.load();expect(elements(page()).some(e=>e.type===SshSetup)).toBe(true);leave();
  change(form(),'host','second.invalid');change(form(),'user','reader');change(form(),'port','2022');
  let pick!:()=>void;api.chooseKey.mockImplementationOnce(()=>new Promise(r=>{pick=()=>r(yes({keyRef:'k',label:'/private/demo.key'}));}));
  const job=click(form(),'key');leave();expect(tagged(form(),'setup').props['data-ssh-pending']).toBe('picker');
  await click(form(),'key');expect(api.chooseKey).toHaveBeenCalledOnce();leave();pick();await job;
  expect(textContent(tagged(form(),'key-label'))).toBe('demo.key');
  expect(tagged(form(),'host').props.value).toBe('second.invalid');expect(tagged(form(),'port').props.value).toBe('2022');
  expect(tagged(form(),'user').props.value).toBe('reader');await click(form(),'inspect');
  let saved!:()=>void;api.connect.mockImplementationOnce(()=>new Promise(r=>{saved=()=>r(yes({id:'second',sample}));}));
  const saving=click(form(),'trust');expect(tagged(form(),'discard').props.disabled).toBe(true);
  leave();saved();await saving;api.view.mockResolvedValue(yes({hosts:[seed,{...seed,id:'second',host:'second.invalid',port:2022,user:'reader'}]}));
  page();await session.load();expect(tagged(page(),'host-select').props.value).toBe('second');
  expect(elements(page()).find(e=>e.type===SshReading)?.props.seed).toBe(sample);
  expect(elements(page()).some(e=>e.type===SshSetup)).toBe(false);
  click(page(),'add');leave();expect(tagged(form(),'host').props.value).toBe('');expect(tagged(form(),'port').props.value).toBe('22');
});
it('shows explicit discard on the first host and restores an expired review to inspect on remount',async()=>{
  vi.useFakeTimers();
  const api=fixture(),session=sshSessionFor(api),form=()=>render(()=>SshSetup({session}));
  expect(has(form(),'discard')).toBe(false);change(form(),'host','test.invalid');change(form(),'user','reader');
  await click(form(),'key');await click(form(),'inspect');unmountHooks();resetLifecycle();
  vi.setSystemTime(Date.now()+TICKET_MS+1);form();
  expect(has(form(),'trust')).toBe(false);expect(textContent(tagged(form(),'error'))).toBe('sshStatus.ticketExpired');
  expect(tagged(form(),'inspect').props.disabled).toBe(false);expect(textContent(tagged(form(),'key-label'))).toBe('test-key');
  await click(form(),'discard');unmountHooks();resetLifecycle();
  expect(tagged(form(),'host').props.value).toBe('');expect(tagged(form(),'user').props.value).toBe('');
  expect(has(form(),'error')).toBe(false);expect(has(form(),'discard')).toBe(false);expect(api.connect).not.toHaveBeenCalled();
});

it('opens the empty-state form on click and keeps the draft across Cancel and Escape until explicitly discarded',async()=>{
  const api=fixture();api.view.mockResolvedValue(yes({hosts:[]}));
  const session=sshSessionFor(api),page=()=>render(()=>SshHostsPage({api})),form=()=>render(()=>SshSetup({session}));
  const leave=()=>{unmountHooks();resetLifecycle();};
  page();await session.load();
  expect(textContent(page())).toBe('sshStatus.emptysshStatus.serverSettings');
  expect(elements(page()).some(e=>e.type===SshSetup)).toBe(false);
  click(page(),'open-setup');expect(elements(page()).some(e=>e.type===SshSetup)).toBe(true);leave();
  change(form(),'host','example.org');change(form(),'user','guest');await click(form(),'key');await click(form(),'close-setup');
  leave();expect(elements(page()).some(e=>e.type===SshSetup)).toBe(false);
  click(page(),'open-setup');leave();expect(tagged(form(),'host').props.value).toBe('example.org');
  expect(textContent(tagged(form(),'key-label'))).toBe('test-key');
  const event={preventDefault:vi.fn()};invoke(tagged(form(),'dialog'),'onCancel',event);
  expect(event.preventDefault).toHaveBeenCalled();expect(session.snapshot().adding).toBe(false);
  leave();click(page(),'open-setup');leave();
  expect(tagged(form(),'user').props.value).toBe('guest');await click(form(),'discard');
  expect(session.snapshot()).toMatchObject({adding:false,draft:{host:'',port:'22',user:'',key:null}});
});
