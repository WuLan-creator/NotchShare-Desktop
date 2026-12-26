'use strict';
const fs=require('node:fs'),path=require('node:path');
const {atomic}=require('../updater/common.cjs');
const {activeSiteView,siteCondition,isFeed}=require('./site-ops.cjs');
const codes=new Set(['kvm_mac_input','kvm_locked','kvm_choose','kvm_peer_pending','kvm_lan_required','kvm_network_quality','kvm_timeout','kvm_connection_failed','kvm_native_failed','kvm_input_unavailable','kvm_paused','kvm_session','kvm_busy','kvm_limit','kvm_legacy_owner','kvm_legacy_unknown','kvm_wayland','kvm_platform','remote_kvm_paused','peer_missing','core_unavailable','core_timeout']);
function code(value){return codes.has(value)?value:'';}
function websiteCounts(state, now) {
  const view = activeSiteView(state.modules);
  const feeds = new Map((state.websiteFeeds || []).filter(isFeed).map(feed => [feed.id, feed]));
  const online = new Set();
  const manual = new Set();
  const requestSources = new Set();
  let sites = 0, issues = 0;
  for (const server of view?.servers || []) {
    if (!server.allowed) continue;
    const feed = isFeed(server);
    if (feed && !feeds.has(server.id)) feeds.set(server.id, server);
    const ops = server.site_ops;
    if (['ok', 'offline'].includes(ops?.status)) sites += ops.sites?.length || 0;
    if (!server.online) continue;
    if (feed) {
      online.add(server.id);
      const connection = feeds.get(server.id);
      const ready = server.manualOnline ?? server.manual_online ?? connection.manualOnline;
      if (connection.manual !== false && ready === true) manual.add(server.id);
    }
    if (feed ? manual.has(server.id) : server.manualOnline !== false) requestSources.add(server.id);
    if (ops?.status !== 'ok') continue;
    for (const site of ops.sites || []) {
      const condition = siteCondition(site, now);
      if (condition === 'issue' || condition === 'login') issues++;
    }
  }
  const requests = (view?.requests || []).filter(r => requestSources.has(r.server) &&
    ['pending', 'shown', 'rejected', 'recognizing'].includes(r.state) &&
    Math.min(r.expires, r.window_expires ?? Infinity) > now / 1000 && r.failures < 3);
  return {
    website_sites: sites, website_issues: issues, website_connections: feeds.size,
    website_online: online.size, website_manual_online: manual.size, website_live_requests: requests.length,
  };
}
function snapshot(state,now=Date.now()){
  const peers=state.peers||[],paths=new Set(peers.filter(p=>p.online).map(p=>p.path));
  const servers=(state.modules?.views?.['server-ops']?.servers||[]).filter(s=>!isFeed(s));
  const numeric=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
  const metrics=servers.filter(s=>s.allowed&&s.online&&['ok','partial'].includes(s.telemetry?.status)&&s.telemetry.sample).slice(0,8).map(s=>{const t=s.telemetry.sample,disks=Array.isArray(t.disks)?t.disks:[],projects=Array.isArray(t.projects)?t.projects:[],d=disks.find(v=>v?.mount==='/')||disks[0];return {sampled_at:numeric(t.sampled_at),cpu_percent:numeric(t.cpu_percent),memory_total:numeric(t.memory?.total_bytes),memory_used:numeric(t.memory?.used_bytes),disk_total:numeric(d?.total_bytes),disk_used:numeric(d?.used_bytes),projects_total:projects.length,projects_running:projects.filter(p=>['running','healthy'].includes(p?.state)).length};});
  const ssh=state.sshOverview?.sample;
  const sshOverview=ssh?{sampled_at:numeric(ssh.at),cpu_percent:numeric(ssh.cpu),
    memory_used:numeric(ssh.memory.used),memory_total:numeric(ssh.memory.total),disk_count:ssh.disks.length}:null;
  const update=state.updates;
  const release=state.workspace&&update?{release:{
    automatic:!!state.workspace.autoUpdate,workload:state.workspace.workload==='economy'?'economy':'balanced',
    github:!!update.github_configured,state:['current','staged','checking','downloading','rolled_back','failed','restarting'].includes(update.state)?update.state:'other',
    target:Number.isSafeInteger(update.available_version)?update.available_version:null,
    source:['github','peer'].includes(update.source)?update.source:null,
    accessError:!!update.github_error,blocked:!!update.auto_blocked,
    macVersion:Number.isSafeInteger(update.mirror_version)?update.mirror_version:null,macError:!!update.mirror_error
  }}:{};
  if(state.workspace){
    // A single direct route is insufficient to diagnose a three-computer setup.
    // Retain aggregate counts only, with no identifiers or network addresses.
    release.direct_peers=peers.filter(p=>p.online&&p.path==='direct').length;
    release.relay_peers=peers.filter(p=>p.online&&p.path==='relay').length;
    // Counts reflect bilateral input access, separate from the clipboard
    // partner and the native keyboard listener's own readiness.
    const sharing=state.sharing;
    if(Array.isArray(sharing?.participants)){
      release.kvm_participants=sharing.participants.length;
      release.kvm_ready_peers=state.kvm?.enabled?peers.filter(p=>p.online&&p.path==='direct'&&
        sharing.participants.includes(p.id)&&sharing.available?.includes(p.id)).length:0;
    }
    if(sharing?.permissions){
      const access=sharing.permissions;
      release.mac_permissions={accessibility:access.accessibility===true,input:access.input===true,screen:access.screen===true};
    }
    const target=peers.find(p=>p.id===state.sharing?.peer);
    release.sharing_path=!target?'none':!target.online?'offline':
      ['direct','relay'].includes(target.path)?target.path:'unknown';
  }
  return {...release,...websiteCounts(state,now),ssh_overview:sshOverview,server_metrics:metrics,server_authorized:servers.filter(s=>s.allowed).length,server_online:servers.filter(s=>s.allowed&&s.online).length,server_telemetry:servers.filter(s=>s.allowed&&s.online&&['ok','partial'].includes(s.telemetry?.status)).length,online:peers.filter(p=>p.online).length,path:paths.has('direct')?'direct':paths.has('relay')?'relay':'unknown',keyboard:state.sharing?.keyboard===true,clipboard:state.sharing?.clipboard===true,kvm_ready:state.kvm?.enabled===true,kvm_active:state.kvm?.active===true,kvm_direction:['send','receive'].includes(state.kvm?.direction)?state.kvm.direction:'',reason:code(state.sharing?.reason),kvm_error:code(state.kvm?.error),core_error:code(state.error),remote_active:!!state.remote?.controller&&state.remote.controller.state!=='ended'||(state.remote?.incoming||[]).length>0,remote_client_ready:state.remote?.engine_ready===true,remote_desktop_ready:state.remote?.desktop_ready===true,host_binding_pending:(state.remote?.host?.pending||[]).length>0,host_service_ready:state.remote?.host?.service?.ready===true};
}
class RuntimeHealth {
  constructor(directory,version){this.file=path.join(directory,'runtime-health.json');this.version=version;this.entries=[];this.last='';this.error='';}
  update(state){
    const status=snapshot(state),key=JSON.stringify(status);if(key===this.last)return;
    const entries=[...this.entries,{time:new Date().toISOString(),...status}].slice(-128);
    try{atomic(this.file,{schema:1,version:this.version,entries});fs.chmodSync(this.file,0o600);this.entries=entries;this.last=key;this.error='';}catch{this.error='health_log_failed';}
  }
  diagnostic(){return {error:this.error,entries:this.entries};}
}
module.exports={RuntimeHealth,snapshot};
