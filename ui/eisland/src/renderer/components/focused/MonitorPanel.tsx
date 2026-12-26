/* eIsland · GPL-3.0-or-later. */
/** Fixed, text-only readouts. A failed or expired source cannot display a current value. */
import {useEffect,useState} from 'react';
import {useTranslation} from 'react-i18next';
import type {MonitorSource,Response} from '@notchshare/../sdk/candidate';
import {expired,failureKey,isReference,sourceRank} from './monitorView';
import {MonitorSetup} from './MonitorSetup';
import './monitor.css';
import {MetricPicker,Observation,Readings} from './MonitorReadings';

export function SavedSource({source:s,now,readOnly=false}:{source:MonitorSource;now:number;readOnly?:boolean}) {
  const {t}=useTranslation(), api=window.notchCandidate?.monitorSources;
  const [error,setError]=useState(''),[pending,setPending]=useState(false);
  useEffect(()=>{if(!s.error)setError('');},[s.error,s.snapshot?.observed_at]);
  const snap=s.snapshot, old=!!snap&&(s.stale||expired(snap,now));
  const visible=snap?.items.filter(item=>s.selected.includes(item.id))||[];
  async function run(call:()=>Promise<Response<boolean>>) {
    setPending(true);setError('');
    try{const r=await call();if(!r.ok)setError(failureKey(r.error));}catch{setError(failureKey());}
    finally{setPending(false);}
  }
  return <article className="settings-card" data-monitor-source-id={s.id}>
    <strong className="settings-card-title">{s.title}</strong>
    <p>{isReference(s)&&t('monitor.local')+' · '}{s.transport.toUpperCase()} · {s.endpoint}</p>
    {s.error&&<p role="alert">{t(failureKey(s.error))} {t('monitor.unknownNow')}</p>}
    {snap&&s.stale&&!expired(snap,now)&&<p role="status">{t('monitor.stale')}</p>}
    {snap && <Observation snapshot={snap} now={now}/>}
    {!snap&&!s.error&&<p>{t('monitor.awaiting')}</p>}
    {snap&&!s.error&&!old&&(visible.length?<Readings items={visible}/>:<p>{t(snap.items.length?'monitor.noneSelected':'monitor.emptySnapshot')}</p>)}
    {error&&(!s.error||error!==failureKey(s.error))&&<p role="alert">{t(error)}</p>}
    {api&&<fieldset disabled={pending||s.checking} className="monitor-controls">
      {!readOnly&&!!snap?.items.length && <details><summary>{t('monitor.metrics')}</summary>
        <MetricPicker items={snap.items} ids={s.selected} change={ids=>void run(()=>api.select(s.id,ids))}/>
      </details>}
      <div className="notchshare-actions">
        <button type="button" data-monitor-refresh onClick={()=>void run(()=>api.refresh(s.id))}>{t(s.checking?'monitor.checking':'monitor.refresh')}</button>
        {!readOnly&&<button type="button" data-monitor-remove onClick={()=>void run(()=>api.remove(s.id))}>{t('monitor.remove')}</button>}
      </div>
    </fieldset>}
  </article>;
}
export function MonitorPanel({sources,readOnly=false}:{sources:MonitorSource[];readOnly?:boolean}) {
  const {t}=useTranslation();
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{const clock=setInterval(()=>setNow(Date.now()),1000);return ()=>clearInterval(clock);},[]);
  const rows=<div className="settings-cards">{[...sources].sort((a,b)=>sourceRank(a,now)-sourceRank(b,now)||a.title.localeCompare(b.title)).map(s=>
    <SavedSource key={s.id} source={s} now={now} readOnly={readOnly}/>)}</div>;
  return <section className="monitor-panel" data-monitor-panel aria-label={t('monitor.title')}>
    {readOnly?<><h3 className="settings-card-title">{t('monitor.title')}</h3>{rows}</>:<MonitorSetup now={now} hasSources={!!sources.length}>{rows}</MonitorSetup>}
  </section>;
}
