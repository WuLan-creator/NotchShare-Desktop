'use strict';
const statuses=new Set(['ok','partial','unavailable','unsupported','stale']);
const states=new Set(['running','stopped','failed','healthy','unhealthy','unknown']);
const n=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=Number.MAX_SAFE_INTEGER?v:null;
const percent=v=>n(v)!==null&&v<=100?v:null;
const rows=(v,max)=>Array.isArray(v)?v.filter(x=>x&&typeof x==='object'&&!Array.isArray(x)).slice(0,max):[];
const text=(v,max=128)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,max):'';
function memory(v,swap=false){if(!v||typeof v!=='object')return null;return {total_bytes:n(v.total_bytes),used_bytes:n(v.used_bytes),[swap?'free_bytes':'available_bytes']:n(v[swap?'free_bytes':'available_bytes']),used_percent:percent(v.used_percent)};}
function telemetry(raw){
  const result={status:statuses.has(raw?.status)?raw.status:'unsupported',received_at:n(raw?.received_at),sample:null};
  const s=raw?.sample;if(!s)return result;
  if(s.version!==1){result.status='unsupported';return result;}
  result.sample={version:1,sampled_at:n(s.sampled_at),interval_seconds:n(s.interval_seconds),cpu_percent:percent(s.cpu_percent),load_average:Array.isArray(s.load_average)&&s.load_average.length===3?s.load_average.map(n):null,memory:memory(s.memory),swap:memory(s.swap,true),uptime_seconds:n(s.uptime_seconds),projects_configured:s.projects_configured===true,
    disks:rows(s.disks,32).map(v=>({mount:text(v.mount,256),total_bytes:n(v.total_bytes),used_bytes:n(v.used_bytes),available_bytes:n(v.available_bytes),used_percent:percent(v.used_percent)})),
    network:rows(s.network,32).map(v=>({interface:text(v.interface,64),rx_bytes:n(v.rx_bytes),tx_bytes:n(v.tx_bytes),rx_bytes_per_second:n(v.rx_bytes_per_second),tx_bytes_per_second:n(v.tx_bytes_per_second)})),
    projects:rows(s.projects,16).map(v=>({id:text(v.id,64),name:text(v.name),source:['systemd','http'].includes(v.source)?v.source:'unknown',state:states.has(v.state)?v.state:'unknown',checked_at:n(v.checked_at),restart_count:n(v.restart_count),http_status:n(v.http_status),latency_ms:n(v.latency_ms)})),
    errors:(Array.isArray(s.errors)?s.errors:[]).filter(v=>typeof v==='string'&&/^(server_)?telemetry_[a-z_]{1,64}$/.test(v)).slice(0,16)};
  return result;
}
module.exports={telemetry};
