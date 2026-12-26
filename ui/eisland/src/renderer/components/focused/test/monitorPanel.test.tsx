/* eIsland · GPL-3.0-or-later. */
/** Exercise the renderer controls and their exact fixed-capability SDK calls. */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {ReactNode} from 'react';
import type {MonitorSource,MonitorSnapshot} from '@notchshare/../sdk/candidate';
import {elements,findElement,hookMocks,invoke,resetState,rewindState,textContent} from '../../test/elementHarness';
import {MonitorSetup,DeveloperBrief} from '../MonitorSetup';
import {SavedSource} from '../MonitorPanel';
import {MetricPicker,Observation,Readings} from '../MonitorReadings';
import {demoEndpoints,example,expired,failureKey,sourceRank} from '../monitorView';
import {installMonitorRoute} from '../monitorNavigation';
import {MonitorLink} from '../MonitorLink';
import {normalizeFocusedPages} from '../pageLayout';

vi.mock('react',async load=>({...await load<typeof import('react')>(),...hookMocks}));
vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string,values?:{seconds:number})=>values?key+' '+values.seconds:key})}));
const now=Date.parse('2026-11-01T10:00:00Z');
const snap=example(now);
const local={schema:'notchshare.connection.v1',transport:'mcp',endpoint:demoEndpoints.mcp,title:'Demo'};
const ok=(result:unknown)=>({ok:true,result,error:''});
const sdk={demo:vi.fn(async()=>ok(local)),preview:vi.fn(async()=>ok(snap)),offline:vi.fn(async()=>ok(snap)),
  add:vi.fn(async()=>ok(true)),remove:vi.fn(async()=>ok(true)),select:vi.fn(async()=>ok(true)),refresh:vi.fn(async()=>ok(true))};
const clipboardWriteText=vi.fn(async(_brief:string)=>true);
const control=(tree:ReactNode,name:string)=>findElement(tree,el=>'data-monitor-'+name in el.props);
const has=(tree:ReactNode,name:string)=>elements(tree).some(el=>'data-monitor-'+name in el.props);
const click=(tree:ReactNode,name:string)=>invoke(control(tree,name),'onClick');
const change=(tree:ReactNode,name:string,value:string)=>invoke(control(tree,name),'onChange',{target:{value}});
const form=(hasSources=false)=>{rewindState();return MonitorSetup({now,hasSources});};
beforeEach(()=>{vi.clearAllMocks();resetState();vi.stubGlobal('window',Object.assign(new EventTarget(),{notchCandidate:{monitorSources:sdk},api:{clipboardWriteText}}));});
afterEach(()=>vi.unstubAllGlobals());

it('starts with connection import and exposes a local demo and copy before the fields even after saving',()=>{
  expect(control(form(),'mode').props.value).toBe('manifest');
  const controls=elements(form());
  expect(controls.findIndex(e=>'data-monitor-demo' in e.props)).toBeLessThan(controls.findIndex(e=>'data-monitor-mode' in e.props));
  expect(has(form(),'manual')).toBe(true);
  expect(has(form(true),'demo')).toBe(true);expect(has(form(true),'mode')).toBe(false);
  expect(has(DeveloperBrief({children:null}),'copy')).toBe(true);
  expect(sdk.demo).not.toHaveBeenCalled();expect(sdk.preview).not.toHaveBeenCalled();expect(sdk.add).not.toHaveBeenCalled();
});
it('starts the reference provider only on click, previews its returned connection and saves a deliberate selection',async()=>{
  await click(form(),'demo');
  expect(sdk.preview).toHaveBeenCalledWith(local,'');expect(sdk.add).not.toHaveBeenCalled();
  let tree=form();expect(has(tree,'result')).toBe(true);expect(has(tree,'token')).toBe(false);
  const picker=findElement(tree,e=>e.type===MetricPicker);
  const pickTree=MetricPicker(picker.props as Parameters<typeof MetricPicker>[0]);
  invoke(findElement(pickTree,e=>e.props['data-monitor-metric-id']==='queue'),'onChange',{target:{checked:false}});
  tree=form();await click(tree,'save');expect(sdk.add).toHaveBeenCalledWith(local,'',['api']);expect(has(form(true),'result')).toBe(false);
});
it.each(['demo_busy','demo_failed'])('explains %s and never silently connects to a process using the demo port',async code=>{
  sdk.demo.mockResolvedValueOnce({ok:false,error:code,result:null});await click(form(),'demo');
  expect(textContent(form())).toContain(failureKey(code));expect(sdk.preview).not.toHaveBeenCalled();expect(sdk.add).not.toHaveBeenCalled();
});
it('invalidates the receipt in the UI after endpoint, transport, manifest or credential edits',async()=>{
  const c={schema:'notchshare.connection.v1',transport:'json',endpoint:'https://status.example.org/data'};
  change(form(),'manifest',JSON.stringify(c));await click(form(),'preview');expect(sdk.preview).toHaveBeenCalledWith(c,'');
  invoke(control(form(),'token'),'onChange');expect(has(form(),'result')).toBe(false);
  await click(form(),'preview');change(form(),'manifest','{');expect(has(form(),'result')).toBe(false);
  await click(form(),'preview');expect(textContent(form())).toContain('monitor.error.connection');
  await click(form(),'manual');change(form(),'endpoint',c.endpoint);await click(form(),'preview');
  change(form(),'transport','json');expect(has(form(),'result')).toBe(false);
  await click(form(),'preview');change(form(),'endpoint',demoEndpoints.json);expect(has(form(),'result')).toBe(false);
  expect(has(form(),'token')).toBe(false);expect(sdk.add).not.toHaveBeenCalled();
});
it('uses only the offline parser for pasted or built-in samples including expired observations',async()=>{
  const old={...snap,observed_at:new Date(now-3600000).toISOString()};sdk.offline.mockResolvedValueOnce(ok(old));
  change(form(),'mode','offline');await click(form(),'example');expect(control(form(),'snapshot').props.value).toContain('notchshare.monitor.v1');
  change(form(),'snapshot',JSON.stringify(old));await click(form(),'preview');
  const tree=form(),observed=findElement(tree,e=>e.type===Observation);
  expect(textContent(Observation(observed.props as Parameters<typeof Observation>[0]))).toContain('monitor.age 3600');
  expect(textContent(Observation({now,snapshot:old}))).toContain('monitor.stale');
  expect(sdk.offline).toHaveBeenCalledWith(JSON.stringify(old));expect(has(tree,'save')).toBe(false);
  expect(sdk.preview).not.toHaveBeenCalled();expect(sdk.demo).not.toHaveBeenCalled();expect(sdk.add).not.toHaveBeenCalled();
});
it('copies only the shareable specification and example, including both exact local addresses',async()=>{
  await click(DeveloperBrief({children:null}),'copy');
  const [brief]=clipboardWriteText.mock.calls[0];
  for(const key of ['notchshare.connection.v1','notchshare.monitor.v1','additionalProperties','NotchShare monitor connection v1','ttl_seconds','--demo',...Object.values(demoEndpoints)])expect(brief).toContain(key);
  expect(sdk.demo).not.toHaveBeenCalled();
});
it('ranks urgent rows, separates state from the value and withholds stale or failed current readings until recovery',async()=>{
  const sample:MonitorSnapshot={...snap,items:[...snap.items,{id:'failed',label:'Failure',state:'critical',value:0,unit:'ms'}]};
  const s:MonitorSource={id:'s1',title:'Example',transport:'json',endpoint:demoEndpoints.json,snapshot:sample,selected:['failed','queue'],checking:false,stale:false,error:''};
  function card(){rewindState();return SavedSource({source:s,now});}
  const read=findElement(card(),e=>e.type===Readings);
  const list=Readings(read.props as Parameters<typeof Readings>[0]);expect(elements(list).filter(e=>e.type==='li').map(e=>e.props['data-monitor-reading'])).toEqual(['failed','queue']);
  expect(textContent(list)).toContain('monitor.state.critical · 0 ms');
  expect(sourceRank(s,now)).toBeLessThan(sourceRank({...s,selected:['api']},now));
  s.error='auth';expect(textContent(card())).toContain('monitor.error.auth');expect(elements(card()).some(e=>e.type===Readings)).toBe(false);
  s.error='';s.stale=true;expect(elements(card()).some(e=>e.type===Readings)).toBe(false);expect(expired(snap,now+120000)).toBe(true);
  s.stale=false;expect(elements(card()).some(e=>e.type===Readings)).toBe(true);
  await click(card(),'refresh');await click(card(),'remove');expect(sdk.refresh).toHaveBeenCalledWith('s1');expect(sdk.remove).toHaveBeenCalledWith('s1');
  const selection=findElement(card(),e=>e.type===MetricPicker);(selection.props.change as (s:string[])=>void)(['api']);expect(sdk.select).toHaveBeenCalledWith('s1',['api']);
});
it('opens website status from the home website button and the settings monitor link without changing visibility',()=>{
  expect(normalizeFocusedPages(null).find(p=>p.id==='websiteStatus')?.visible).toBe(false);
  const store={setMaxExpandTab:vi.fn(),setMaxExpand:vi.fn()};installMonitorRoute(window,()=>store);
  for(const props of [{home:true},{}])invoke(findElement(MonitorLink(props),e=>e.type==='button'),'onClick');
  expect(store.setMaxExpandTab.mock.calls).toEqual([['websiteStatus'],['websiteStatus']]);expect(store.setMaxExpand).toHaveBeenCalledTimes(2);
});
