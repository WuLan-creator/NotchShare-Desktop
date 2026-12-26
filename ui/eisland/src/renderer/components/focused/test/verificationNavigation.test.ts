import {afterEach,expect,it,vi} from 'vitest';
import type {MaxExpandTab} from '../../../store/types';
import {installMonitorRoute,SECTION_ROUTE,serverDestination,takeSiteSection,verificationNavigation,type SiteSection} from '../monitorNavigation';
afterEach(()=>{takeSiteSection();vi.unstubAllGlobals();});
function setup(state='maxExpand',tab:MaxExpandTab='aiChat',initial?:SiteSection){
  let section=initial;
  const target=new EventTarget();vi.stubGlobal('window',target);
  const store={state,maxExpandTab:tab,setMaxExpandTab(t:MaxExpandTab){this.maxExpandTab=t;},setMaxExpand(){this.state='maxExpand';},setIdle(){this.state='idle';}};
  installMonitorRoute(target,()=>store);
  const mount=()=>target.addEventListener(SECTION_ROUTE,()=>{section=takeSiteSection()??undefined;});
  return {store,mount,section:()=>section,select:(v:SiteSection)=>{section=v;},nav:verificationNavigation()};
}
it('opens verification once and stays there when the request ends',()=>{
 const {store,nav,mount,section}=setup();mount();nav.open();nav.open();
 expect([store.maxExpandTab,section(),nav.active]).toEqual(['websiteStatus','requests',true]);
 nav.finish();expect([store.state,store.maxExpandTab,section(),nav.active]).toEqual(['maxExpand','websiteStatus','requests',false]);
});
it('preserves manual navigation during background refresh and honors an explicit click',()=>{
 const {nav,section,mount,select}=setup('maxExpand','websiteStatus','status');mount();
 nav.open();select('status');nav.open();expect(section()).toBe('status');
 nav.open(true);expect(section()).toBe('requests');
 select('status');nav.finish();expect(section()).toBe('status');
});
it('keeps historical notice links on the same verification page',()=>{
 expect(serverDestination('history')).toBe('requests');
});
it('leaves a newly selected manual page alone on completion',()=>{
 const {store,nav,mount}=setup('idle');mount();nav.open();store.setMaxExpandTab('todo');nav.finish();
 expect([store.state,store.maxExpandTab]).toEqual(['maxExpand','todo']);
});
it('defers unsolicited verification navigation while choosing a todo deadline',()=>{
 const {store,mount}=setup('maxExpand','todo');mount();
 let choosing=true;
 const nav=verificationNavigation(()=>choosing);
 nav.open();expect([store.maxExpandTab,nav.active]).toEqual(['todo',false]);
 choosing=false;nav.open();
 expect([store.maxExpandTab,nav.active]).toEqual(['websiteStatus',true]);
});
