/* eIsland - https://github.com/JNTMTMTM/eIsland
 * Copyright (C) 2026 JNTMTMTM and pyisland.com. GPL-3.0-or-later.
 */
/** @file publicSites.test.tsx @description Verify the public panel on an unpaired desktop and its narrow actions. @author Codex */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { PublicSitesView } from '@notchshare/../sdk/candidate';
import { elements, findElement, hookMocks, invoke, resetState, rewindState, textContent } from '../../test/elementHarness';
import WebsiteStatus, {PublicSiteList} from '../WebsiteStatus';
import WebsitePage from '../WebsitePage';

const model = vi.hoisted(() => ({
  state:{modules:{items:[{id:'server-ops',enabled:true}],views:{'server-ops':{servers:[] as {id:string;allowed:boolean}[]}}, siteError:'private-error'}},
  error:'private-error', act:vi.fn(),
}));
vi.mock('react', async load => ({...await load<typeof import('react')>(), ...hookMocks}));
vi.mock('react-i18next', () => ({useTranslation:() => ({t:(key:string, values?:{ms?:number;status?:string}) =>
  [key, values?.ms, values?.status].filter(value => value !== undefined).join(' ')})}));
vi.mock('../../states/maxExpand/components/notchShare/useNotchShare', () => ({useNotchShare:() => model}));
const ok = async () => ({ok:true, result:true});
const api = {add:vi.fn(ok), check:vi.fn(ok), remove:vi.fn(ok)};
beforeEach(() => {
  vi.clearAllMocks(); resetState();
  model.state.modules.views['server-ops'].servers = [];
  vi.stubGlobal('window', {notchCandidate:{publicSites:api}});
});
afterEach(() => vi.unstubAllGlobals());

it('keeps site status, verification and its history reachable without exposing agent settings',()=>{
  const render=()=>{rewindState();return WebsitePage()};
  for(const enabled of [false,true]){
    model.state.modules.items[0].enabled=enabled;
    const tabs=(tree:ReactNode)=>elements(tree).filter(e=>'data-site-tab' in e.props);
    expect(tabs(render()).map(e=>e.props['data-site-tab'])).toEqual(['status','requests']);
    expect(tabs(render()).map(textContent)).toEqual(['wiSite.runtime','wiSite.verify']);
    invoke(findElement(render(),e=>e.props['data-site-tab']==='requests'),'onClick');
    const history=findElement(render(),e=>'data-verification-history' in e.props);
    expect(history.type).toBe('section');
    expect(textContent(history)).toContain('notchVerification.records');
    expect(findElement(render(),e=>'data-verification-pending' in e.props).type).toBe('section');
    expect(elements(render()).some(e=>'data-site-history' in e.props)).toBe(false);
    expect(findElement(render(),e=>'data-site-section' in e.props).props['data-site-section']).toBe('requests');
    invoke(findElement(render(),e=>e.props['data-site-tab']==='status'),'onClick');
    expect(findElement(render(),e=>'data-site-section' in e.props).props['data-site-section']).toBe('status');
    expect(model.act).not.toHaveBeenCalled();
  }
});

it('keeps both groups in place as providers and requests change',()=>{
  const view=model.state.modules.views['server-ops'];
  Object.assign(view,{servers:[{id:'native',allowed:true},{id:'feed-local',allowed:true,manualOnline:true}],requests:[{server:'feed-local'}]});
  const render=()=>{rewindState();return WebsitePage();};
  try{
    invoke(findElement(render(),e=>e.props['data-site-tab']==='requests'),'onClick');
    expect(findElement(render(),e=>'data-verification-history' in e.props).type).toBe('section');
    Object.assign(view,{requests:[{server:'feed-local'},{server:'native'}]});
    expect(findElement(render(),e=>'data-verification-history' in e.props).type).toBe('section');
  }finally{invoke(findElement(render(),e=>e.props['data-site-tab']==='status'),'onClick');Reflect.deleteProperty(view,'requests');}
});

it('separates unconfigured and offline evidence from incidents and defers generic management until opened', () => {
  for (const servers of [[], [{id:'pending',allowed:false}]]) {
    model.state.modules.views['server-ops'].servers = servers;
    rewindState();
    const page = WebsiteStatus();
    expect(textContent(page)).toContain(servers.length?'wiSite.gap.unauthorized':'wiSite.gap.unconfigured');
    expect(elements(page).some(e=>e.type===PublicSiteList)).toBe(false);
    for (const hidden of ['notchSites.search','notchSites.bridgeError','notchSites.description','private-error']) {
      expect(textContent(page)).not.toContain(hidden);
    }
    expect(elements(page).some(e => e.type === 'input')).toBe(false);
  }
  model.state.modules.views['server-ops'].servers = [{id:'authorized',allowed:true}];
  rewindState();
  const render=()=>{rewindState();return WebsiteStatus();};
  expect(textContent(render())).toContain('wiSite.gap.offline');
  const management=findElement(render(),e=>'data-site-management' in e.props);
  expect(management.props.open).toBeUndefined();
  invoke(management,'onToggle',{currentTarget:{open:true}});
  expect(elements(render()).some(e=>e.type===PublicSiteList)).toBe(true);
});

it('renders local response time and calls only add, check and remove with bounded arguments', async () => {
  const PublicPanel=PublicSiteList;
  const view:PublicSitesView = {storageError:false,sites:[{id:'unit',url:'https://public.example/',mode:'http',status:'healthy',
    code:200,checked:1000,responseMs:24,failures:0,alerted:false,checking:false,observed:null,expires:null,event:null,lastValid:null}]};
  resetState();
  const render = () => { rewindState(); return PublicPanel({view}); };
  let tree = render();
  expect(textContent(tree)).toContain('publicSites.latency 24');
  expect(textContent(tree)).toContain('HTTP 200');
  invoke(findElement(tree, el => el.type === 'input'), 'onChange', {target:{value:'https://new.example/health'}});
  invoke(findElement(tree, el => el.type === 'select'), 'onChange', {target:{value:'json'}});
  tree = render();
  await invoke(findElement(tree, el => el.type === 'form'), 'onSubmit', {preventDefault:vi.fn()});
  expect(api.add).toHaveBeenCalledWith('https://new.example/health','json');
  for (const action of ['check','remove'] as const) {
    invoke(findElement(tree, el => el.type === 'button' && textContent(el) === 'publicSites.' + action), 'onClick');
    expect(api[action]).toHaveBeenCalledWith('unit');
  }
  expect(model.act).not.toHaveBeenCalled();
  Object.assign(view.sites[0], {status:'local_offline',code:null,responseMs:null,
    lastValid:{status:'healthy',code:200,responseMs:24,checked:1000,observed:null,expires:null}});
  const offline = textContent(render());
  expect(offline).toContain('publicSites.current publicSites.status.local_offline');
  expect(offline).toContain('publicSites.previous 24 publicSites.status.healthy');
  expect(offline).not.toContain('publicSites.latency 24');
});
