/* eIsland · GPL-3.0-or-later. */
import type {SiteIssueTarget} from '@notchshare/../sdk/candidate';
/** Explicit navigation also works when the user has hidden the website page. */
export const MONITOR_ROUTE='notchshare:open-monitor';
const SERVER_STATUS_ROUTE='notchshare:open-server-status';
export type SiteSection='status'|'requests';
/** Native notices use the historic 'server' page for several distinct destinations. */
export function serverDestination(view?:string):SiteSection|'modules'|'serverStatus' {
  if(view==='connect')return 'modules';
  if(view==='sites')return 'status';
  if(view==='status'||view==='server')return 'serverStatus';
  // The native attention shortcut uses page('server') without a subview.
  return 'requests';
}
export const SECTION_ROUTE='notchshare:site-section';
let pending:SiteSection|null=null;
let pendingIssue:SiteIssueTarget|undefined;
export function takeSiteSection(){const s=pending;pending=null;return s}
export function takeSiteIssue(){const issue=pendingIssue;pendingIssue=undefined;return issue}
export function openSiteSection(section:SiteSection='status',issue?:SiteIssueTarget) {
  pending=section;
  pendingIssue=issue;
  window.dispatchEvent(new Event(MONITOR_ROUTE));
  window.dispatchEvent(new Event(SECTION_ROUTE));
}
export function openServerStatus(){window.dispatchEvent(new Event(SERVER_STATUS_ROUTE))}
export function installMonitorRoute(target:EventTarget,store:()=>{setMaxExpandTab:(tab:'websiteStatus'|'serverStatus')=>void;setMaxExpand:()=>void}) {
  const open=(tab:'websiteStatus'|'serverStatus')=>{const current=store();current.setMaxExpandTab(tab);current.setMaxExpand();};
  target.addEventListener(MONITOR_ROUTE,()=>open('websiteStatus'));
  target.addEventListener(SERVER_STATUS_ROUTE,()=>open('serverStatus'));
}

/** A request can draw attention once. Its completion leaves the current page alone. */
export function verificationNavigation(blocked=()=>false) {
  let active=false;
  return {
    get active(){return active;},
    open(activate=false){
      if(!activate&&(active||blocked()))return;
      active=true;
      openSiteSection('requests');
    },
    finish(){
      active=false;
    },
  };
}
