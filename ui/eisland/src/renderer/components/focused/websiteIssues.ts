/* eIsland · GPL-3.0-or-later. */
import type {ServerOpsView,WebsiteDetailField,WebsiteIncident,WebsiteRepair,WebsiteStatus} from '@notchshare/../sdk/candidate';

export const WEBSITE_DETAIL_FIELDS=['component','last_success_at','next_expected_at','http_status','latency_ms','consecutive_failures'] as const satisfies readonly WebsiteDetailField[];
export type DetailField=typeof WEBSITE_DETAIL_FIELDS[number];
type Source=ServerOpsView['servers'][number];
const legacyFields:DetailField[]=['component','last_success_at','next_expected_at'];
function fieldsFor(s:Source):DetailField[]{
  if(!s.id.startsWith('feed-')||s.detailFields===undefined)return legacyFields;
  if(!Array.isArray(s.detailFields))return [];
  return [...new Set(s.detailFields)].filter((f):f is DetailField=>WEBSITE_DETAIL_FIELDS.some(k=>k===f));
}
function reasonLabel(s:Source,code:string){
  if(!s.id.startsWith('feed-')||!s.reasonLabels||!code)return '';
  const value=Object.getOwnPropertyDescriptor(s.reasonLabels,code)?.value;
  return typeof value==='string'?value.trim():'';
}
type GapKind='offline'|'stale'|'missing'|'invalid'|'unsupported'|'empty'|'unconfigured'|'unauthorized';
export interface SiteGap {kind:GapKind;source:string;sourceId:string;count:number;sites?:Pick<WebsiteStatus,'site_id'|'name'>[]}
export interface SiteIssue {
  source:string;sourceId:string;site:WebsiteStatus;incident?:WebsiteIncident;attempt?:WebsiteRepair;
  kind:'failed'|'degraded'|'rateLimit'|'login'|'verification';reason:string;label:string;detailFields:DetailField[];priority:number;at:number;
}
export function canRequestSiteRepair(row:SiteIssue){
  return !row.sourceId.startsWith('feed-')&&!!row.incident&&!row.attempt&&(row.kind==='failed'||row.kind==='degraded');
}
const severity:Record<string,number>={critical:0,error:1,warning:2};
const time=(value:string|null)=>value?Date.parse(value):NaN;
const incidentTime=(i:WebsiteIncident)=>time(i.updated_at)||time(i.opened_at)||0;
function activeIncidents(events:WebsiteIncident[]){
  const latest=new Map<string,WebsiteIncident>();
  for(const i of events){
    const old=latest.get(i.incident_id);
    if(!old||i.revision>old.revision||(i.revision===old.revision&&incidentTime(i)>=incidentTime(old)))latest.set(i.incident_id,i);
  }
  const bySite=new Map<string,WebsiteIncident>();
  for(const i of [...latest.values()].filter(i=>i.event==='open'||i.event==='update')
    .sort((a,b)=>severity[a.severity]-severity[b.severity]||incidentTime(b)-incidentTime(a))){
    if(!bySite.has(i.site_id))bySite.set(i.site_id,i);
  }
  return bySite;
}

/** Only the authenticated business observation can establish a current site fault. */
export function websiteIssues(servers:readonly Source[],now=Date.now()){
  const issues:SiteIssue[]=[],gaps:SiteGap[]=[];
  let nextExpiry=Infinity;
  const allowed=servers.filter(s=>s.allowed);
  if(!servers.length)gaps.push({kind:'unconfigured',source:'',sourceId:'',count:0});
  for(const server of servers.filter(s=>!s.allowed))gaps.push({kind:'unauthorized',source:server.name,sourceId:server.id,count:0});
  for(const server of allowed){
    const ops=server.site_ops,source=server.name,sourceId=server.id;
    const gap=(kind:GapKind,sites?:SiteGap['sites'])=>gaps.push({kind,source,sourceId,count:sites?.length||0,sites});
    if(!server.online||ops?.status==='offline'){
      gap('offline',ops?.sites.filter(s=>s.enabled&&s.status==='waiting_verification').map(({site_id,name})=>({site_id,name})));
      continue;
    }
    if(!ops||ops.status==='unsupported'){gap('unsupported');continue;}
    if(ops.status!=='ok'){gap('invalid');continue;}
    if(!ops.sites.length){gap('empty');continue;}
    const incidents=activeIncidents(ops.incidents),detailFields=fieldsFor(server);
    const attempts=new Map<string,WebsiteRepair>();
    for(const a of ops.repairs){
      const prev=attempts.get(a.incident_id);
      if(!prev||(a.updated_at||'')>(prev.updated_at||'')||(a.updated_at===prev.updated_at&&a.revision>prev.revision))attempts.set(a.incident_id,a);
    }
    const stale:Pick<WebsiteStatus,'site_id'|'name'>[]=[],missing:typeof stale=[];
    for(const site of ops.sites){
      if(!site.enabled||site.status==='paused'||site.display_status==='paused')continue;
      const at=time(site.observed_at),ttl=site.stale_after_seconds;
      if(!Number.isFinite(at)||at>now+300_000||!ttl||!Number.isFinite(ttl)||ttl<0){missing.push({site_id:site.site_id,name:site.name});continue;}
      const expires=at+ttl*1000;
      if(site.stale||expires<=now){stale.push({site_id:site.site_id,name:site.name});continue;}
      nextExpiry=Math.min(nextExpiry,expires);
      const status=site.display_status;
      if(status==='unknown'){missing.push({site_id:site.site_id,name:site.name});continue;}
      const kind=status==='failed'||status==='degraded'?status:
        status==='waiting_verification'?(['source_login_required','login_required'].includes(site.reason_code)?'login':'verification'):
        status==='backoff'&&site.reason_code==='source_rate_limit'?'rateLimit':null;
      if(!kind)continue;
      const incident=incidents.get(site.site_id),label=reasonLabel(server,site.reason_code);
      issues.push({source,sourceId,site,kind,incident,label,detailFields:detailFields===legacyFields&&!site.component?detailFields.slice(1):detailFields,attempt:!sourceId.startsWith('feed-')&&incident?attempts.get(incident.incident_id):undefined,
        at:incident?incidentTime(incident)||at:at,
        priority:Math.min({failed:1,degraded:2,login:3,verification:3,rateLimit:4}[kind],incident?severity[incident.severity]??4:4),
        reason:site.reason_text.trim()||label||incident?.reason_text.trim()||site.reason_code||''});
    }
    if(stale.length)gap('stale',stale);
    if(missing.length)gap('missing',missing);
  }
  issues.sort((a,b)=>a.priority-b.priority||Number(b.site.display_status==='failed')-Number(a.site.display_status==='failed')
    ||b.at-a.at||a.site.name.localeCompare(b.site.name)||a.sourceId.localeCompare(b.sourceId)||a.site.site_id.localeCompare(b.site.site_id));
  return {issues,gaps,nextExpiry};
}
