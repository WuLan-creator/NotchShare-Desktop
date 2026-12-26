import { useTranslation } from 'react-i18next';
import { useLayoutEffect } from 'react';
import useIslandStore from '../../store/isLandStore';
import type { CandidateState } from '@notchshare/../sdk/candidate';
import { MonitorLink } from './MonitorLink';
import { PairCodeHome, disclosureKey } from './DevicePairCode';
import { IslandIcon } from './IslandIcon';
import { serverSummary } from './serverSummary';

type Action = 'devices'|'sharing'|'files'|'remote'|'server';
const pct=(v?:number|null)=>v!=null && Number.isFinite(v)?Math.round(v)+'%':'—';

export function IslandHome({state,error,go}:{state:CandidateState|null;error:string;go:(key:Action)=>void}) {
  const {t}=useTranslation();
  const reminder=!!state?.desktop?.prompts?.length;
  useLayoutEffect(()=>{
    if (!reminder && useIslandStore.getState().state==='maxExpand') window.api?.expandWindowSettings(0,false,true);
    return ()=>{
      const next=useIslandStore.getState();
      if(next.state==='maxExpand') window.api?.expandWindowSettings(0,next.maxExpandTab==='todo');
    };
  },[reminder]);
  const peer=state?.peers.find(p=>p.online) || state?.peers[0];
  const system=state?.system?.platform==='win32'?state.system:state?.peers.find(p=>p.online&&p.system?.platform==='win32')?.system || state?.system;
  const ops=state?.modules?.views['server-ops'];
  const server=ops?.servers.find(s=>s.allowed&&!s.id.startsWith('feed-')&&s.online)||
    ops?.servers.find(s=>s.allowed&&!s.id.startsWith('feed-'));
  const live=serverSummary(state),ssh=state?.sshOverview;
  const status=peer?.online?t('notchShare.'+(['direct','relay'].includes(peer.path)?peer.path:'online'))+' · '+peer.rtt_ms+' ms':t(peer?'notchShare.offline':'notchShare.devices');
  const meters=system && <span className="wi-meters" title={system.platform==='win32'?'Windows':'UOS'}>
        {[[system.platform==='win32'?'Win · CPU':'CPU',system.cpu_percent],[t('wi.mem'),100*system.memory_used/system.memory_total]].map(([label,v])=>
          <span key={String(label)}><i><i style={{width:pct(v as number)}}/></i>{label} {pct(v as number)}</span>)}
      </span>;
  return <div className="wi-home" data-notchshare="live" data-notch-view="home">
    {state&&!peer?<PairCodeHome key={disclosureKey(state)} go={()=>go('devices')} meters={meters} homeError={error}/>:<button className="wi-computer" data-notch-nav="devices" onClick={()=>go('devices')}>
      <span className="wi-art"><IslandIcon id="devices"/></span>
      <strong>{peer?.name || t(state?'wi.pair':'notchShare.starting')}</strong>
      <small>{error || status}</small>
      {meters}
    </button>}
    <div className="wi-face" aria-hidden="true"><i/><i/></div>
    <div className="wi-actions">{(['files','sharing','clipboard','remote'] as const).map(key=>
      <button type="button" key={key} data-notch-nav={key==='clipboard'?undefined:key}
        data-ready={key==='sharing'?!!(peer?.online&&state?.kvm?.enabled&&!state?.kvm?.error):key==='clipboard'?!!(peer?.online&&state?.clipboard?.enabled&&!state?.clipboard?.error):undefined}
        onClick={()=>{
          go(key==='clipboard'?'sharing':key);
          if(key==='clipboard') requestAnimationFrame(()=>document.querySelector('[data-notch-card=clipboard]')?.scrollIntoView({block:'nearest'}));
        }}>
        <IslandIcon id={key}/><span>{t(key==='sharing'?'wi.keyboard':'notchShare.'+key)}</span>
      </button>)}</div>
    <div className="wi-home-footer"><button type="button" className="wi-server" title={live?.source||ssh?.host} onClick={()=>go('server')}>
      <IslandIcon id="server"/><strong>{t('notchShare.server')}</strong>
      {live ? <><span>CPU {pct(live.cpu)}</span><span>{t('wi.mem')} {pct(live.memory)}</span>
        {live.disks.slice(0,2).map((d,i)=><span key={i} title={d.mount}>{t('wi.disk')}{i+1} {pct(d.used)}</span>)}</> :
        <span>{t(!state?'notchShare.starting':ssh?(ssh.error?'wi.noData':'sshStatus.reading'):
          !ops?.enabled?'wi.disabled':!server?'wi.unauthorized':!server.online?'notchShare.offline':'wi.noData')}</span>}
    </button><MonitorLink home/></div>
  </div>;
}
