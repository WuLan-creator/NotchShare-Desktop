'use strict';
const {randomUUID}=require('node:crypto');
const hour=3600000, MAX=128;
const rank={failure:1,critical:2,action:3};
const pageId=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(s);
function validate(episodes) {
  if (episodes===undefined) return;
  if (!Array.isArray(episodes)||episodes.length>MAX||episodes.some(e=>!pageId(e?.pageId)||
    !pageId(e.id)||typeof e.incident!=='string'||e.incident.length>100||
    !Object.hasOwn(rank,e.level)||!Number.isSafeInteger(e.at)||!Number.isSafeInteger(e.until)||
    typeof e.ack!=='boolean')) throw Error('storage_error');
}
function visible(item,now) {
  const start=item.until||item.at;
  return !item.ack && start<=now && start+hour>now;
}
function tomorrow(now) {
  const d = new Date(now);
  d.setDate(d.getDate()+1);d.setHours(9,0,0,0);
  return d.getTime();
}
function choose(row,noticeId,choice,now,write) {
  const found=[...row.incidents.values()].find(n=>n.id===noticeId);
  if(!found||!['ack','hour','tomorrow','resume'].includes(choice))throw Error('invalid_notice');
  const ids=new Set([...row.incidents.values()].filter(n=>n===found||found.group&&n.group===found.group).map(n=>n.id));
  const episodes=(row.config.episodes||[]).map(e=>ids.has(e.id)?{...e,ack:choice==='ack',
    at:choice==='resume'?now:e.at,until:choice==='tomorrow'?tomorrow(now):choice==='hour'?now+hour:0}:e);
  write({episodes});
}
// Only bounded event metadata goes to disk. No diagnostic text, answer, image or URL.
function observe(row,doc,now,write) {
  const previous=new Map((row.config.episodes||[]).map(e=>[e.pageId,e]));
  const legacy=new Map((row.config.snoozes||[]).map(e=>[e.pageId,e]));
  const active=new Map(), recovered=new Map(row.recovered);
  for(const s of doc.status) {
    const prior=previous.get(s.id);
    if(s.state==='ok'&&(!s.attention||s.attention==='healthy')) {
      if(prior) {
        previous.delete(s.id);
        if(row.incidents.has(s.id))recovered.set(s.id,{kind:'recovery',name:s.name,id:prior.id,at:now,silent:!visible(prior,now)});
      }
      continue;
    }
    if(!['error','warning'].includes(s.state)||s.attention==='detail'||s.attention==='healthy')continue;
    const level=s.attention||'failure';
    const incident=s.incident_id||s.since||'';
    const same=prior&&(!incident||!prior.incident||incident===prior.incident)&&rank[level]<=rank[prior.level];
    let event=prior;
    if(!same) {
      const old=legacy.get(s.id);
      const until=old&&(!old.since||!s.since||old.since===s.since)&&old.until>now?old.until:0;
      // Upgrades have no event ledger. Preserve old faults in details without a startup storm.
      const baseline=row.config.episodes===undefined&&!until&&level==='failure'&&!s.action_path;
      event={pageId:s.id,id:randomUUID(),incident,level,at:now,ack:baseline,until};
    } else if(!prior.incident&&incident)event={...prior,incident};
    previous.delete(s.id);previous.set(s.id,event);
    recovered.delete(s.id);
    active.set(s.id,{id:event.id,kind:'incident',name:s.name,since:s.since,reason:s.reason,
      action_path:s.action_path,at:event.at,count:s.checks||1,group:s.group_id,level,
      silent:!!same&&(!row.incidents.has(s.id)||row.incidents.get(s.id).silent===true)&&(!event.until||event.until>now||event.until+hour<=now)});
  }
  const episodes=[...previous.values()].slice(-MAX);
  if(row.config.snoozes||JSON.stringify(row.config.episodes)!==JSON.stringify(episodes))write({episodes,snoozes:undefined});
  row.incidents=active;row.recovered=recovered;
}
function list(row,now) {
  const events=new Map((row.config.episodes||[]).map(e=>[e.id,e]));
  const notices=[], groups=new Map();
  for(const n of row.incidents.values()) {
    const e=events.get(n.id);
    if(!e)continue;
    const notice={...n,mutedUntil:e.until,acknowledged:e.ack,archived:!visible(e,now),
      expiresAt:(e.until||e.at)+hour};
    // Group only alerts whose producer proves a common cause. Keep each page in health details.
    if(n.group&&!notice.archived&&!n.action_path) {
      const first=groups.get(n.group);
      if(first){first.related=(first.related||1)+1;continue;}
      groups.set(n.group,notice);
    }
    notices.push(notice);
  }
  return notices.concat([...row.recovered.values()].slice(-64));
}
module.exports={validate,choose,observe,list,hour};
