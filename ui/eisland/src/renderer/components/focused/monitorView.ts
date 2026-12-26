/* eIsland · GPL-3.0-or-later. */
import type {MonitorConnection, MonitorItem, MonitorSnapshot, MonitorSource} from '@notchshare/../sdk/candidate';

export const demoBase='http://127.0.0.1:47661/notchshare-demo/';
export const demoEndpoints={mcp:demoBase+'mcp',json:demoBase+'status.json'};
export const isReference=(c:Pick<MonitorConnection,'transport'|'endpoint'>)=>(c.transport==='mcp'||c.transport==='json')&&c.endpoint===demoEndpoints[c.transport];
const ranks={critical:0,warning:1,unknown:2,ok:3};
export const ordered=(items:MonitorItem[])=>[...items].sort((a,b)=>ranks[a.state]-ranks[b.state]||a.label.localeCompare(b.label));
export const expired=(s:MonitorSnapshot,now:number)=>now>=Date.parse(s.observed_at)+s.ttl_seconds*1000;
export function sourceRank(source:MonitorSource,now:number) {
  if(source.error || source.stale || !source.snapshot || expired(source.snapshot,now))return 1;
  return Math.min(4,...source.snapshot.items.filter(i=>source.selected.includes(i.id)).map(i=>ranks[i.state]));
}
export function example(now:number):MonitorSnapshot {
  return {schema:'notchshare.monitor.v1',title:'Example',observed_at:new Date(now).toISOString(),ttl_seconds:120,
    items:[{id:'queue',label:'Queue',state:'warning',value:12},{id:'api',label:'API',state:'ok',value:24,unit:'ms'}]};
}
// Only known error codes reach localized text. Never render an exception, header, or response body.
const failures:Record<string,string>={
  invalid_connection:'connection',invalid_snapshot:'snapshot',invalid_response:'response',too_large:'response',
  invalid_token:'token',token_forbidden:'demoToken',auth:'auth',credential_locked:'vault',storage_error:'storage',busy:'busy',offline:'offline',closed:'operation',
  blocked_address:'address',redirect:'redirect',unsupported_mcp:'mcp',session_lost:'mcp',session_cleanup:'mcp',
  dns_failed:'network',timeout:'network',cancelled:'network',http_error:'network',network:'network',
  demo_busy:'demoBusy',demo_failed:'demoFailed',preview_required:'preview',invalid_selection:'selection',
  duplicate:'duplicate',missing:'missing',limit:'limit',operation_failed:'operation'
};
export const failureKey=(code?:string)=>'monitor.error.'+(Object.hasOwn(failures,code||'')?failures[code!]:'operation');
