/* eIsland · GPL-3.0-or-later. */
import {afterEach,expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import type {ServerOpsView,WebsiteIncident,WebsiteStatus as Site} from '@notchshare/../sdk/candidate';
import WebsiteStatus from '../WebsiteStatus';
import {canRequestSiteRepair,websiteIssues} from '../websiteIssues';

const now=Date.UTC(2026,0,15),date=(ms:number)=>new Date(ms).toISOString();
type Source=ServerOpsView['servers'][number];
let servers:Source[]=[];
vi.mock('react-i18next',()=>({useTranslation:()=>({t:(s:string)=>s})}));
vi.mock('../../states/maxExpand/components/notchShare/useNotchShare',()=>({useNotchShare:()=>({
  state:{modules:{views:{'server-ops':{servers}}}},error:'',act:vi.fn()
})}));
afterEach(()=>{servers=[];vi.restoreAllMocks();});
const site=(site_id:string,status:string,extra:Partial<Site>={}):Site=>({
  site_id,name:site_id,status,display_status:status,enabled:true,stale:false,kind:'source',component:'fetch',
  reason_code:'',reason_text:'',observed_at:date(now),stale_after_seconds:60,last_success_at:null,next_expected_at:null,
  consecutive_failures:null,http_status:null,latency_ms:null,item_count:null,...extra,
});
const source=(id:string,sites:Site[],incidents:WebsiteIncident[]=[],overrides:Partial<Source>={}):Source=>({
  id,name:id,online:true,allowed:true,site_ops:{status:'ok',inventory_revision:1,inventory_total:sites.length,sites,incidents,repairs:[]},...overrides,
});
const incident=(id:string,severity:string,revision=1,event='open'):WebsiteIncident=>({
  site_id:id,incident_id:'incident-'+id,component:'fetch',reason_text:'Incident explanation',reason_code:'test',
  revision,event,severity,opened_at:date(now-3000),updated_at:date(now-2000),
});
const rate=site('limited','backoff',{reason_code:'source_rate_limit',reason_text:'Upstream returned 429'});
const login=site('sign-in','waiting_verification',{reason_code:'source_login_required',reason_text:'Session expired on the source'});
const queued=site('ordinary-queue','backoff',{reason_code:'queue_deferred',reason_text:'Not due yet'});
it('shows only fresh actionable observations and orders issues across sources, prioritizing critical incidents',()=>{
  const list=websiteIssues([
    source('first',[rate,queued,site('paused','paused'),site('disabled','failed',{enabled:false}),site('healthy','healthy'),
      site('later','scheduled'),site('routine','backoff'),login,site('verify','waiting_verification')]),
    source('second',[site('fault','failed'),site('degraded','degraded'),site('critical','degraded',{reason_text:'Reported cause'})],
      [incident('healthy','critical'),incident('critical','critical'),incident('fault','critical',2,'resolved'),incident('fault','critical')]),
    source('not-authorized',[site('hidden','failed')],[],{allowed:false})
  ],now);
  expect(list.issues.map(i=>i.site.site_id)).toEqual(['critical','fault','degraded','sign-in','verify','limited']);
  expect(list.issues[0].reason).toBe('Reported cause');expect(list.issues[1].incident).toBeUndefined();
  expect(list.issues.at(-1)).toMatchObject({kind:'rateLimit',reason:rate.reason_text});expect(list.gaps).toMatchObject([{kind:"unauthorized",sourceId:"not-authorized"}]);
});
it('separates expired, missing, invalid and offline observations, suppressing all cached reasons and repair controls',()=>{
  const last=site('old','failed',{observed_at:date(now-60_000),reason_text:'Do not publish'});
  const rows=[last,site('none','failed',{observed_at:null,stale:true}),site('clock','failed',{observed_at:date(now+300_001)}),
    site('noTTL','failed',{stale_after_seconds:null}),site('unknown','unknown'),site('flag','degraded',{stale:true})];
  const offline=source('offline',[last],[]);offline.site_ops!.status='offline';
  const invalid=source('invalid',[last]);invalid.site_ops!.status='invalid';
  const missing=source('no-capability',[]);delete missing.site_ops;
  const all=websiteIssues([source('live',rows),offline,source('transport-down',[rate],[],{online:false}),invalid,missing,source('empty',[])],now);
  expect(all.issues).toHaveLength(0);
  expect(all.gaps.map(g=>[g.sourceId,g.kind,g.count])).toEqual([['live','stale',2],['live','missing',4],['offline','offline',0],
    ['transport-down','offline',0],['invalid','invalid',0],['no-capability','unsupported',0],['empty','empty',0]]);
  const current=source('source',[rate]);
  expect(websiteIssues([current],now+59_999).nextExpiry).toBe(now+60_000);
  expect(websiteIssues([current],now+60_000).gaps[0].kind).toBe('stale');
});
it('renders reported causes and a separate sign-in hint ahead of coverage and collapsed management',()=>{
  vi.spyOn(Date,'now').mockReturnValue(now);
  servers=[source('personal',[queued,rate,login,site('old','failed',{stale:true,reason_text:'obsolete failure'})])];
  const html=renderToStaticMarkup(<WebsiteStatus/>);
  expect(html).toContain('data-website-import');expect(html).not.toContain('wiImport.filesHint');
  expect(html).not.toContain('website-import-files');
  expect(html).toContain('data-site-kind="login"');expect(html).toContain('data-site-login-hint');
  expect(html).toContain(login.reason_text);expect(html).toContain(rate.reason_text);
  expect(html).toContain('data-site-kind="rateLimit"');expect(html).toContain('data-site-gap="stale"');
  expect(html).toContain('data-site-gap-id="old"');expect(html).not.toContain('data-site-id="old"');
  for(const absent of ['ordinary-queue','obsolete failure','data-monitor-setup','type="url"','<img','data-site-no-issues'])expect(html).not.toContain(absent);
  expect(html.indexOf('data-site-incidents')).toBeLessThan(html.indexOf('data-site-evidence'));
  expect(html.indexOf('data-site-evidence')).toBeLessThan(html.indexOf('data-site-management'));
  servers=[source('verified',[queued,site('good','healthy')])];
  expect(renderToStaticMarkup(<WebsiteStatus/>)).toContain('data-site-no-issues');
});

it('renders only configured fields in anomaly details, treats reason labels as text, and never offers repairs to feeds',()=>{
  vi.spyOn(Date,'now').mockReturnValue(now);
  const row=site('test','failed',{reason_text:'Reported cause',reason_code:'custom',http_status:429,latency_ms:0,consecutive_failures:0});
  const i=incident('test','error');
  const feed=source('feed-test',[row],[i]);
  feed.reasonLabels=Object.assign(Object.create({inherited:'do not display'}),{custom:'<b>Template label</b>'});
  feed.detailFields=['http_status','latency_ms','consecutive_failures'];
  servers=[feed];
  const render=()=>renderToStaticMarkup(<WebsiteStatus/>);
  let html=render();
  expect(html).toMatch(/data-site-reason[^>]*><span data-site-reason-label[^>]*>&lt;b&gt;Template label&lt;\/b&gt;<\/span> Reported cause<\/p>/);
  expect(html).not.toContain('<b>Template label');
  expect(html).toContain('0 ms');expect(html).toContain('429');
  const fields=(markup:string)=>[...markup.matchAll(/data-site-detail-field="([^"]+)"/g)].map(m=>m[1]);
  expect(fields(html)).toEqual(feed.detailFields);expect(html).not.toContain('data-site-repair');
  expect(canRequestSiteRepair(websiteIssues(servers,now).issues[0])).toBe(false);
  for(const reason of ['','<b>Template label</b>']){
    row.reason_text=reason;html=render();
    expect(html).toContain('data-site-reason-label');expect(html.match(/Template label/g)).toHaveLength(1);
  }
  row.reason_code='inherited';feed.detailFields=[];html=render();expect(fields(html)).toEqual([]);expect(html).not.toContain('do not display');
  delete feed.detailFields;expect(fields(render())).toEqual(['component','last_success_at','next_expected_at']);
  feed.detailFields=['http_status','unsupported' as 'http_status','http_status'];expect(fields(render())).toEqual(['http_status']);
  servers=[source('paired',[row],[i])];expect(render()).toContain('data-site-repair');
});
