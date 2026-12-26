import React,{useEffect,useRef,useState} from 'react';
import type {ModuleUIProps,ServerOpsRequest,ServerOpsView} from '../../../ui/sdk/candidate';
import {errorText,moduleLabels as t,serverOpsStates,attachmentStates,captchaRefreshOutcomes} from '../../../ui/island/candidate-text';

const requestKey=(r:ServerOpsRequest)=>JSON.stringify([r.server,r.id,r.revision]);
type Source=ServerOpsView['servers'][number];
const connected=(s?:Source)=>!!s?.online&&s.allowed&&(s.id.startsWith('feed-')?s.manualOnline===true&&s.manualEnabled===true&&!!s.websiteOrigin&&!!s.name:true);
function SourceName({s}:{s:Source}){
  return <><bdi>{s.name}</bdi>{s.websiteOrigin&&<> · <bdi dir="ltr" data-website-origin>{s.websiteOrigin}</bdi></>}</>;
}
function RequestCard({request:r,sdk,report,source}:Pick<ModuleUIProps,'sdk'|'report'>&{request:ServerOpsRequest;source?:Source}){
  const online=connected(source);
  const [answer,setAnswer]=useState(''),[busy,setBusy]=useState(false),[large,setLarge]=useState(false),[broken,setBroken]=useState(false),[now,setNow]=useState(Date.now());
  const input=useRef<HTMLInputElement>(null),shown=useRef(false);
  const available=['pending','shown','rejected'].includes(r.state)&&r.expires>now/1000&&r.failures<3;
  const hasImage=!!r.image_base64&&['image/png','image/jpeg'].includes(r.image_mime||'')&&r.image_base64.length<=349528&&/^[A-Za-z0-9+/]+={0,2}$/.test(r.image_base64);
  const expired=r.state==='expired'||(!['accepted','cancelled'].includes(r.state)&&r.expires<=now/1000);
  const refreshing=r.state==='refreshed'&&!expired;
  const refreshTimedOut=expired&&(r.refresh_timed_out||r.state==='refreshed');
  const outcome=captchaRefreshOutcomes[r.refresh_outcome||(refreshTimedOut?'timed_out':'')];
  const canRefresh=online&&!busy&&r.failures<3&&['pending','shown','rejected','expired'].includes(expired?'expired':r.state);
  const canEdit=available&&online&&hasImage&&!broken;
  async function act(name:string,data:Record<string,unknown>={}){
    try{const result=await sdk.action('module_action',{module:'server-ops',name,data:{server:r.server,id:r.id,revision:r.revision,...data}});report(result.ok?'':result.error||'module_failed');return result.ok;}
    catch{report('module_unavailable');return false;}
  }
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
  useEffect(()=>{if(!canEdit){setAnswer('');setLarge(false);sdk.moduleFocus(false);}},[canEdit,sdk]);
  useEffect(()=>{if(canEdit&&!shown.current){shown.current=true;void act('shown');}},[canEdit]);
  useEffect(()=>()=>{void sdk.moduleFocus(false);},[sdk]);
  async function submit(e:React.FormEvent){
    e.preventDefault();if(!canEdit||busy||!answer.trim())return;
    let value=answer.trim();setAnswer('');setBusy(true);
    const pending=act('submit',{answer:value});value='';
    try{await pending;}finally{setBusy(false);}
  }
  return <article className="incoming module-request" data-manual-verification data-actionable={canEdit} aria-label={t.request}>
    {source&&<p data-verification-source>{source.id.startsWith('feed-')?t.verificationSource:t.pairedSource} · <SourceName s={source}/></p>}
    <div className="heading"><strong>{r.job_name||t.request}</strong><span role="status">{outcome?.title||(refreshing?t.refreshWaiting:serverOpsStates[expired?'expired':r.state])}</span></div>
    <p className="muted">{(available||refreshing)&&<>{refreshing?t.refreshRemaining:t.inputRemaining} {Math.max(0,Math.ceil(r.expires-now/1000))} {t.seconds} · </>}{t.failures} {r.failures}/3</p>
    {r.auto_allowed&&<p className="muted">{t.autoAttempts} {r.auto_attempts||0}/2 {r.auto_attempts===2&&r.state!=='recognizing'?t.manualOnly:''}</p>}
    {!online&&available&&<p role="status">{t.offlineRequest}</p>}
    {available&&<div className="verification-entry">
      {hasImage&&!broken?
        <button type="button" className={large?'module-image enlarged':'module-image'} title={large?t.reduce:t.enlarge} aria-label={large?t.reduce:t.enlarge} aria-expanded={large} onClick={()=>setLarge(!large)}>
          <img src={`data:${r.image_mime};base64,${r.image_base64}`} alt={t.image} draggable={false} onError={()=>{setBroken(true);setAnswer('');}}/>
        </button>
      :<p className="error" role="alert">{t.imageFailed}</p>}
      <form onSubmit={submit} autoComplete="off">
        <label>{t.answer}<input ref={input} data-answer type="text" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} maxLength={128} value={answer} disabled={busy||!canEdit} onChange={e=>setAnswer(e.target.value)} onFocus={()=>sdk.moduleFocus(true)} onBlur={()=>sdk.moduleFocus(false)}/></label>
        <div className="row"><button className="primary" data-verification-submit type="submit" disabled={busy||!answer.trim()||!canEdit}>{busy?t.busy:t.submit}</button>
          <button type="button" disabled={busy||!online} onClick={async()=>{setAnswer('');setBusy(true);try{await act('refresh');}finally{setBusy(false);}}}>{t.refresh}</button>
          <button type="button" data-verification-later disabled={busy} onClick={async()=>{setAnswer('');await act('later');}}>{t.later}</button></div>
      </form>
    </div>}
    {(expired||outcome)&&<p role="status">{outcome?.detail||t.expiredHint}</p>}
    {!available&&canRefresh&&<button type="button" data-refresh-challenge disabled={busy} onClick={async()=>{setAnswer('');setBusy(true);try{await act('refresh');}finally{setBusy(false);}}}>{t.getChallenge}</button>}
    {r.error&&<p className="error" role="alert">{errorText(r.error)}</p>}
  </article>;
}

export function Expanded({summary,view,sdk,report,focusRequest,hasWebsiteTasks,standalone}:ModuleUIProps & {hasWebsiteTasks?:boolean}){
  const [selected,setSelected]=useState(''),previousFocus=useRef(focusRequest);
  const panel=useRef<HTMLDivElement>(null);
  const [now,setNow]=useState(Date.now());
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
  const requests=view?.requests||[];
  const hasConnectedSource=view?.servers.some(connected);
  const unavailableSources=view?.servers.filter(s=>!connected(s)&&
    (!standalone||!hasConnectedSource||requests.some(r=>r.server===s.id)));
  const first=requests.find(r=>requestKey(r)===view?.attentionKey)||
    requests.find(r=>['pending','shown','rejected'].includes(r.state)&&r.expires>now/1000&&r.failures<3&&r.image_base64&&connected(view?.servers.find(s=>s.id===r.server)))||requests[0];
  const chosen=previousFocus.current!==focusRequest?first:requests.find(r=>requestKey(r)===selected)||first;
  useEffect(()=>{if(previousFocus.current!==focusRequest){previousFocus.current=focusRequest;if(first)setSelected(requestKey(first));}},[focusRequest,first]);
  useEffect(()=>{const scroller=panel.current?.closest<HTMLElement>('[data-site-section="requests"]');if(view?.attentionKey&&scroller)scroller.scrollTop=0;},[view?.attentionKey,focusRequest]);
  if(!summary.enabled)return null;
  return <div ref={panel} className="module-expanded">
    {view?.error&&<p className="error" role="alert">{errorText(view.error)}</p>}
    {!view&&<p>{t.waiting}</p>}
    {view&&!view.servers.length&&<p>{t.noServers}</p>}
    {hasConnectedSource&&!requests.length&&!hasWebsiteTasks&&<p>{t.noRequests}</p>}
    {chosen&&<RequestCard key={requestKey(chosen)} request={chosen} sdk={sdk} report={report} source={view?.servers.find(s=>s.id===chosen.server)}/>}
    {requests.length>1&&<label>{t.request}<select value={chosen?requestKey(chosen):''} onChange={e=>setSelected(e.target.value)}>{requests.map(r=>{
      const s=view?.servers.find(s=>s.id===r.server);
      return <option key={requestKey(r)} value={requestKey(r)}>{[s?.name,s?.websiteOrigin,r.job_name||t.request,serverOpsStates[r.state]].filter(Boolean).join(' · ')}</option>;
    })}</select></label>}
    {unavailableSources?.map(s=><p key={s.id} data-verification-connection={s.manualEnabled===false?'read-only':'offline'}><SourceName s={s}/> · {s.manualEnabled===false?t.readOnlySource:t.manualOffline}</p>)}
    {!!view?.deferred_count&&<p role="status">{t.moreRequests} {view.deferred_count} {t.moreRequestsHint}</p>}
    {view&&!!view.jobs?.length&&<details key={view.attentionKey||'jobs'} className="incoming" data-attachment-jobs><summary>{t.attachments}</summary>{view.jobs.map(j=>{
      const current=requests.find(r=>r.server===j.server&&r.job_id===j.job_id);
      const expired=current&&current.expires<=now/1000&&!['accepted','cancelled'].includes(current.state);
      const active=current&&['pending','shown','rejected'].includes(current.state)&&!expired;
      const online=view.servers.some(s=>s.id===j.server&&s.online&&s.allowed);
      const outcome=current?.refresh_outcome?captchaRefreshOutcomes[current.refresh_outcome]:undefined;
      const label=!online?t.offline:outcome?outcome.title:expired?(current.refresh_timed_out||current.state==='refreshed'?t.refreshTimedOut:t.expiredHint):current?.state==='refreshed'?t.refreshWaiting:active?attachmentStates.waiting_verification:now/1000-j.updated_at>60?t.staleJob:attachmentStates[j.state];
      return <p key={j.server+':'+j.job_id} role="status">{j.job_name} · {label}</p>;
    })}</details>}
  </div>;
}
