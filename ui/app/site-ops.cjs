'use strict';
// Allowlisted public observations. Leases and producer commands never enter renderer state.
const states=new Set(['healthy','degraded','failed','waiting_verification','login_required','paused','unknown','scheduled','backoff']);
const repairs=new Set(['queued','claimed','dispatched','running','validating','succeeded','failed','blocked','not_started','timed_out','cancelled']);
const text=(v,max=512)=>typeof v==='string'&&!/[\x00-\x1f]/.test(v)?v.slice(0,max):'';
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(v)?v:'';
const number=(v,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=0&&v<=max?v:null;
const date=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v)&&Number.isFinite(Date.parse(v))?v:null;
function staleObservation(site, now) {
  const observed = Date.parse(site.observed_at);
  const ttl = number(site.stale_after_seconds, 604800);
  return !ttl || !Number.isFinite(observed) || observed > now + 300000 || observed + ttl * 1000 <= now;
}

// Cached module views can outlive the observation even while the connection is online.
function siteCondition(site, now) {
  if (!site.enabled || site.stale || staleObservation(site, now) || site.reason_code === 'queue_deferred') return;
  const status = site.display_status ?? site.status;
  if (site.status === 'paused' || status === 'paused') return;
  if (status === 'healthy') return 'healthy';
  if (site.status === 'healthy') return;
  if (status === 'backoff' && site.reason_code === 'source_rate_limit') return 'issue';
  if (status === 'login_required') return 'login';
  if (!['failed', 'degraded', 'waiting_verification'].includes(status)) return;
  return ['source_login_required', 'login_required'].includes(site.reason_code) ? 'login' : 'issue';
}

const isFeed = server => typeof server.id === 'string' && server.id.startsWith('feed-');
function activeSiteView(modules) {
  const view = modules?.views?.['server-ops'];
  if (view?.enabled === false || (view?.state && view.state !== 'running')) return;
  return view;
}
function siteOps(raw,online,now=Date.now()){
 const empty=status=>({status,inventory_revision:0,inventory_total:0,sites:[],incidents:[],repairs:[]});
 if(!raw)return empty('unsupported');
 if(raw.schema_version!==1||!Array.isArray(raw.sites)||raw.sites.length>512||raw.inventory_total!==raw.sites.length||!Array.isArray(raw.incidents)||raw.incidents.length>128||!Array.isArray(raw.repairs)||raw.repairs.length>128)return empty('invalid');
 const sites=raw.sites.map(r=>({site_id:id(r.site_id),name:text(r.name,128),kind:['platform','source'].includes(r.kind)?r.kind:'source',enabled:r.enabled===true,status:states.has(r.status)?r.status:'unknown',sequence:number(r.sequence),component:text(r.component,32),reason_code:id(r.reason_code),reason_text:text(r.reason_text),observed_at:date(r.observed_at),last_success_at:date(r.last_success_at),next_expected_at:date(r.next_expected_at),last_data_change_at:date(r.last_data_change_at),stale_after_seconds:number(r.stale_after_seconds,604800),consecutive_failures:number(r.consecutive_failures,1000000),http_status:number(r.http_status,599),latency_ms:number(r.latency_ms,86400000),item_count:number(r.item_count)}));
 if(sites.some(r=>!r.site_id||!r.name)||new Set(sites.map(r=>r.site_id)).size!==sites.length)return empty('invalid');
 for (const site of sites) {
   if (site.status === 'login_required') {
     site.status = 'waiting_verification';
     if (site.reason_code !== 'queue_deferred') site.reason_code = 'source_login_required';
   }
   site.stale = site.enabled && staleObservation(site, now);
   site.display_status = !online || site.stale ? 'unknown' : !site.enabled ? 'paused' : site.status;
 }
 const incidents=raw.incidents.map(r=>({incident_id:id(r.incident_id),revision:number(r.revision),site_id:id(r.site_id),component:text(r.component,32),severity:['warning','error','critical'].includes(r.severity)?r.severity:'warning',event:['open','update','resolved'].includes(r.event)?r.event:'resolved',reason_code:id(r.reason_code),reason_text:text(r.reason_text),opened_at:date(r.opened_at),updated_at:date(r.updated_at)}));
 const attempts=raw.repairs.map(r=>({attempt_id:id(r.attempt_id),incident_id:id(r.incident_id),revision:number(r.revision),state:repairs.has(r.state)?r.state:'blocked',executor_id:text(r.executor_id,128),message_id:text(r.message_id,128),turn_id:text(r.turn_id,128),reason_code:id(r.reason_code),summary:text(r.summary),updated_at:date(r.updated_at),mail_status:['none','pending','provider_accepted','delivered','failed'].includes(r.mail_status)?r.mail_status:'none'}));
 return {status:online?'ok':'offline',inventory_revision:number(raw.inventory_revision),inventory_total:sites.length,sites,incidents,repairs:attempts};
}
const severity = { warning: 1, error: 2, critical: 3 };
function activeIncidents(events) {
  const latest = new Map();
  for (const event of events) {
    if (!event.incident_id) continue;
    const old = latest.get(event.incident_id);
    if (old) {
      const order = event.revision - old.revision ||
        (event.updated_at || event.opened_at || '').localeCompare(old.updated_at || old.opened_at || '');
      if (order < 0 || (order === 0 && old.event === 'resolved')) continue;
    }
    latest.set(event.incident_id, event);
  }
  const bySite = new Map();
  for (const event of latest.values()) {
    if (!['open', 'update'].includes(event.event) || event.reason_code === 'queue_deferred') continue;
    if (!bySite.has(event.site_id)) bySite.set(event.site_id, []);
    bySite.get(event.site_id).push(event);
  }
  return bySite;
}

class SiteAlerts{
 constructor({file,alert,now=()=>Date.now(),save=require('../updater/common.cjs').atomic,isMuted=()=>false}){Object.assign(this,{file,alert,now,save,isMuted});this.error='';this.seen={};this.pending=null;try{const v=JSON.parse(require('fs').readFileSync(file,'utf8'));if(v?.schema===1&&v.seen&&Object.keys(v.seen).length<=1024)this.seen=v.seen;}catch(e){if(e.code!=='ENOENT')this.error='repair_storage';} }
  update(modules) {
    const view = activeSiteView(modules);
    if (!view || this.error) return;
    const now = this.now();
    const candidates = new Map();
    const recovered = new Set();
    for (const server of view.servers || []) {
      const ops = server.site_ops;
      if (!server.online || !server.allowed || ops?.status !== 'ok') continue;
      const incidents = activeIncidents(ops.incidents || []);
      for (const site of ops.sites || []) {
        const condition = siteCondition(site, now);
        const siteKey = server.id + ':site:' + site.site_id;
        if (condition === 'healthy' && this.seen[siteKey]) recovered.add(siteKey);
        // Verification takes priority. Remember recoveries but leave new alerts unconsumed.
        if (!condition || condition === 'healthy' || modules.urgent || this.isMuted(server.id, site.site_id)) continue;
        const events = incidents.get(site.site_id) || [];
        // Imported feeds omit incident records. A fresh healthy sample ends the episode.
        const waiting = site.status === 'waiting_verification' && site.display_status === 'waiting_verification';
        if (!events.length && (condition === 'login' || waiting || isFeed(server))) {
          candidates.set(siteKey, { rank: 1, payload: { server: server.id, site: site.site_id } });
        }
        for (const event of events) {
          const key = condition === 'login' || waiting ? siteKey : server.id + ':' + event.incident_id;
          const rank = severity[event.severity];
          if (rank > (candidates.get(key)?.rank || 0)) {
            candidates.set(key, { rank, payload: { server: server.id, site: site.site_id, incident: event.incident_id } });
          }
        }
      }
    }
    // Retain active keys before old history, with stable ordering even for oversized batches.
    const batch = [...candidates].sort(([a, x], [b, y]) => y.rank - x.rank || a.localeCompare(b)).slice(0, 1024);
    const fresh = batch.filter(([key, item]) => item.rank > (this.seen[key]?.rank || 0));
    if (!fresh.length && !recovered.size) return;
    const next = { ...this.seen };
    for (const key of recovered) delete next[key];
    for (const [key, item] of fresh) next[key] = { rank: item.rank, at: now };
    const active = new Set(batch.map(([key]) => key));
    const entries = Object.entries(next).sort(([a, x], [b, y]) =>
      Number(active.has(b)) - Number(active.has(a)) || y.at - x.at);
    const saved = Object.fromEntries(entries.slice(0, 1024));
    try { this.save(this.file, { schema: 1, seen: saved }); }
    catch { this.error = 'repair_storage'; return; }
    this.seen = saved;
    if (fresh.length) this.alert(fresh[0][1].payload);
  }
}
module.exports={siteOps,SiteAlerts,siteCondition,activeSiteView,isFeed,staleObservation};
