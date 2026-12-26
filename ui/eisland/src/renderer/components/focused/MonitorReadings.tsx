/* eIsland · GPL-3.0-or-later. */
import {useTranslation} from 'react-i18next';
import type {MonitorItem,MonitorSnapshot} from '@notchshare/../sdk/candidate';
import {expired,ordered} from './monitorView';

export function Observation({snapshot,now}:{snapshot:MonitorSnapshot;now:number}) {
  const {t}=useTranslation();
  return <p><time dateTime={snapshot.observed_at}>{new Date(snapshot.observed_at).toLocaleString()}</time>
    {' · '}{t('monitor.age',{seconds:Math.max(0,Math.floor((now-Date.parse(snapshot.observed_at))/1000)),ttl:snapshot.ttl_seconds})}
    {expired(snapshot,now)&&' · '+t('monitor.stale')}</p>;
}
export function Readings({items}:{items:MonitorItem[]}) {
  const {t}=useTranslation();
  return <ul className="monitor-readings">{ordered(items).map(i=><li key={i.id} data-monitor-reading={i.id} data-state={i.state}>
    <span><strong>{i.label}</strong> · {t('monitor.state.'+i.state)}</span>
    {i.value!==undefined&&<><span className="monitor-separator" aria-hidden="true"> · </span><span className="monitor-value">{i.value}{i.unit&&' '+i.unit}</span></>}{i.detail&&<small>{i.detail}</small>}
  </li>)}</ul>;
}
export function MetricPicker({items,ids,change}:{items:MonitorItem[];ids:string[];change:(ids:string[])=>void}) {
  const {t}=useTranslation();
  return <fieldset className="monitor-choices"><legend>{t('monitor.metrics')}</legend>
    {ordered(items).map(item=><label key={item.id}><input type="checkbox" data-monitor-metric-id={item.id}
      checked={ids.includes(item.id)} onChange={e=>change(e.target.checked?[...ids,item.id]:ids.filter(id=>id!==item.id))}/>
      {item.label} <small>{item.id}</small></label>)}
  </fieldset>;
}
