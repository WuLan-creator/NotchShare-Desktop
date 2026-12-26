/*
 * eIsland - https://github.com/JNTMTMTM/eIsland
 * Copyright (C) 2026-present JNTMTMTM and pyisland.com.
 * Original author: JNTMTMTM https://github.com/JNTMTMTM
 * NotchShare integration. GPL-3.0-or-later; author attributions retained.
 */
/** @file NotchShareTab.tsx @description Native collaboration application on the original eIsland state machine. @author 鸡哥 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { IslandPage } from '@notchshare/../sdk/candidate';
import { islandFileDrop } from '@notchshare/island-file-drop';
import { labels as copy, states, errorText } from '@notchshare/candidate-text';
import { RemotePanel } from '@notchshare/remote-panel';
import { ServerStatus } from '@notchshare/server-status';
import { Settings as ServerSettings } from '@notchshare/../../modules/server-ops/ui/Settings';
import { Expanded as ServerRequests } from '@notchshare/../../modules/server-ops/ui/Expanded';
import { useNotchShare, useNotchInputFocus } from './useNotchShare';
import { SharingControls, NotchCard } from './NotchShareControls';
import './notchShare.css';
import { MonitorLink } from '../../../../focused/MonitorLink';
import { PairCodeConnect, PairCodeDisclosure, disclosureKey } from '../../../../focused/DevicePairCode';
import { IslandHome } from '../../../../focused/IslandHome';
import { IslandIcon } from '../../../../focused/IslandIcon';
import { openServerStatus, openSiteSection } from '../../../../focused/monitorNavigation';

type View = 'home' | 'devices' | 'files' | 'sharing' | 'remote' | 'server' | 'requests';
const views: View[] = ['devices', 'files', 'sharing', 'remote', 'server', 'requests'];
const done = new Set(['completed', 'failed', 'cancelled', 'declined', 'expired', 'paused']);
const bytes = (n: number) => n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

/** Render the original settings-style application layout; every view keeps maxExpand geometry. */
let lastDeviceView: View = 'home';
let lastFileView = 'send';

type PairModel=Pick<ReturnType<typeof useNotchShare>,'act'|'report'>;
function LegacyDevicePairing({nearby,...model}:PairModel&{nearby?:{id:string;name:string}[]}){
  const {t}=useTranslation(),[open,setOpen]=useState(false);
  return <details className="settings-card" data-pair-fallback onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{t('devicePair.otherWays')}</summary>{open&&<LegacyDeviceFields nearby={nearby} {...model}/>}
  </details>;
}
function LegacyDeviceFields({nearby,act,report}:PairModel&{nearby?:{id:string;name:string}[]}){
  const {t}=useTranslation(),[ticket,setTicket]=useState(''),[invite,setInvite]=useState('');
  return <>
    {nearby&&<NotchCard title={t('notchShare.nearbyDevices.title')}>
      {!nearby.length&&<p>{t('notchShare.nearbyDevices.empty')}</p>}
      {nearby.map(device=><div className="notchshare-actions" key={device.id}>
        <span>{device.name}</span><button onClick={()=>void act('pair_nearby',{peer:device.id})}>{t('notchShare.nearbyDevices.pair')}</button>
      </div>)}
    </NotchCard>}
    <div className="settings-card">
      <div className="notchshare-actions"><button onClick={async()=>{
        const r=await act<{ticket:string}>('invite');if(r)setInvite(r.ticket);
      }}>{t('devicePair.invite')}</button></div>
      {invite&&<>
        <textarea aria-label={t('devicePair.inviteReady')} value={invite} readOnly onFocus={e=>e.target.select()} rows={2}/>
        <button onClick={async()=>{
          try{await navigator.clipboard.writeText(invite);}
          catch{report({ok:false,result:null,error:'operation_failed'});}
        }}>{t('devicePair.copy')}</button>
      </>}
      <label className="settings-field"><span className="settings-field-label">{t('devicePair.invitation')}</span>
        <textarea className="settings-field-input" value={ticket} onChange={e=>setTicket(e.target.value)} rows={2}/></label>
      <button disabled={!ticket.trim()} onClick={async()=>{
        const input=ticket.trim();setTicket('');await act('join',{ticket:input});
      }}>{t('devicePair.join')}</button>
      <p>{t('notchShare.compare')}</p>
    </div>
  </>;
}

export function NotchShareTab({ focused = false }: { focused?: boolean } = {}) {
  const { t } = useTranslation();
  const model = useNotchShare(), { state, act, report, error } = model;
  const initialView = document.documentElement.dataset.notchView;
  const [view, setView] = useState<View>(initialView === 'incoming' ? 'files' : (initialView === 'home' || views.includes(initialView as View)) ? initialView as View : focused?lastDeviceView:'devices');
  const [peer, setPeer] = useState('');
  const drop = useSyncExternalStore(islandFileDrop.subscribe, islandFileDrop.getSnapshot);
  const { selection, busy } = drop;
  const [fileView, setFileView] = useState(initialView === 'incoming' ? 'incoming' : lastFileView), [serverView, setServerView] = useState('status');
  const focus = useNotchInputFocus(), panel = useRef<HTMLDivElement>(null);
  const peers = state?.peers || [], target = peer || (peers.length === 1 ? peers[0].id : '');
  const summary = state?.modules?.items.find(item => item.id === 'server-ops');
  const server = state?.modules?.views['server-ops'];
  const requests = state?.transfers.filter(v => v.direction === 'receive' && v.state === 'offered') || [];
  function navigate(next: View) {
    if(focused && next==='server') {openServerStatus();return}
    if(focused && next==='requests') {openSiteSection('requests');return}
    lastDeviceView=next; setView(next); panel.current?.scrollTo(0, 0);
  }
  useEffect(() => { lastFileView = fileView; }, [fileView]);
  useEffect(() => {
    delete document.documentElement.dataset.notchView;
    const onRoute = (event: Event) => {
      delete document.documentElement.dataset.notchView;
      const route = (event as CustomEvent<{page?: IslandPage; view?: string; sending?: boolean}>).detail;
      if (route.sending) { navigate('files'); setFileView('send'); return; }
      if (route.view === 'incoming') { navigate('files'); setFileView('incoming'); return; }
      const next = route.view || (route.page === 'server' ? 'requests' : route.page === 'files' ? 'files' : 'devices');
      if (next==='home' || views.includes(next as View)) navigate(next as View);
    };
    window.addEventListener('notchshare:route', onRoute);
    return () => window.removeEventListener('notchshare:route', onRoute);
  }, []);
  useEffect(() => {
    if (drop.dragging || drop.busy) return;
    if (state?.page === 'files') navigate('files');
  }, [state?.page]);
  // Pending credentials/requests remain discoverable even if the application mounted after navigation.
  const remoteAttention = !!state?.remote?.credential || !!state?.remote?.incoming.some(r => r.state === 'waiting') || !!state?.remote?.host?.pending.length;
  useEffect(() => { if (remoteAttention && !drop.dragging && !drop.busy) navigate('remote'); }, [remoteAttention]);
  useEffect(() => { if (peer && !peers.some(v => v.id === peer)) setPeer(''); }, [peers, peer]);
  useEffect(() => { islandFileDrop.selectPeer(peer); }, [peer]);
  async function choose(folder = false) {
    try { const value = report(await (folder ? window.notchCandidate.selectFolders() : window.notchCandidate.select())); if (value) islandFileDrop.select(value); }
    catch { report({ ok: false, result: null, error: 'operation_failed' }); }
  }
  async function send() {
    await islandFileDrop.send(window.notchCandidate, target);
  }
  const props = summary ? { summary, view: server, sdk: window.notchCandidate, focusRequest: state?.modules?.focusRequest || 0, report: (value: string) => report({ ok: !value, result: true, error: value }), standalone: true } : null;
  const pages = (items: string[], selected: string, change: (v: string) => void) => <div className="settings-lyrics-source-options notchshare-segments">{items.map(key => <button key={key} className={`settings-lyrics-source-btn ${key === selected ? 'active' : ''}`} aria-pressed={key === selected} onClick={() => change(key)}>{t(`notchShare.${key}`)}{key === 'incoming' && requests.length > 0 ? ` (${requests.length})` : ''}</button>)}</div>;
  useEffect(()=>{if (state?.pairs?.length && view==='home') navigate('devices');},[state?.pairs?.length,view]);
  if (focused && view==='home') return <IslandHome state={state} error={error || (state?.error ? errorText(state.error) : '')} go={navigate}/>;
  return <div className="max-expand-settings notchshare-native" data-notchshare="live" onFocusCapture={focus} onBlurCapture={() => queueMicrotask(focus)}>
    <div className="max-expand-settings-layout">
      <nav className="max-expand-settings-sidebar" aria-label={t('maxExpand.nav.notchShare')}>
        {focused && <button className="wi-back" onClick={()=>navigate('home')}><IslandIcon id="back"/>{t('wi.notchShare')}</button>}
        {(focused ? views.filter(v => !['server', 'requests'].includes(v)) : views).map(key => <button key={key} data-notch-nav={key} type="button" className={`max-expand-settings-sidebar-item ${view === key ? 'active' : ''}`} aria-current={view === key ? 'page' : undefined} onClick={() => navigate(key)}><span className="sidebar-dot" />{t(`notchShare.${key}`)}{key === 'requests' && state?.modules?.urgent ? ` (${state.modules.urgent})` : ''}</button>)}
        <button className="max-expand-settings-sidebar-item" data-notch-settings onClick={async () => { await window.notchCandidate.page('settings'); await window.notchCandidate.toggle(true); }}><span className="sidebar-dot" />{t('notchShare.preferences')}</button>
      </nav>
      <div ref={panel} className="max-expand-settings-panel settings-scrollbar-thin" data-notch-view={view}>
        <h2 className="max-expand-settings-title">{t(`notchShare.${view}`)}</h2>
        {error && <p role="alert">{error}</p>}
        {drop.error && <p role="alert">{drop.error === 'file_drop_busy' ? t('notchShare.dropBusy') : errorText(drop.error)}</p>}
        {state?.error && <p role="alert">{errorText(state.error)}</p>}
        {!state && <p role="status">{t('notchShare.starting')}</p>}
        {state && !state.persistent && <p role="status">{copy.ephemeral}</p>}
        {view === 'devices' && <div className="settings-cards">
          <div className="wi-device-pairing">
            <section className="settings-card wi-pair-local" aria-labelledby="wi-pair-local-title">
              <h3 className="settings-card-title" id="wi-pair-local-title">{t('devicePair.thisDevice')}</h3>
              <PairCodeDisclosure key={disclosureKey(state)}/>
            </section>
            <PairCodeConnect currentPeer={peers.find(p=>p.online)??peers[0]}/>
          </div>
          {peers.map(device => <NotchCard key={device.id} title={device.name} hint={device.online ? `${t(`notchShare.${device.path === 'direct' ? 'direct' : device.path === 'relay' ? 'relay' : 'online'}`)} · ${device.rtt_ms} ms` : t('notchShare.offline')}>
            <div className="notchshare-actions"><button onClick={() => { setPeer(device.id); navigate('files'); }}>{t('notchShare.send')}</button><button onClick={() => navigate('remote')}>{t('notchShare.remote')}</button><details><summary>{t('notchShare.manage')}</summary><button onClick={() => { void act('revoke', { peer: device.id }); }}>{copy.revoke}</button></details></div>
          </NotchCard>)}
          {(state?.pairs || []).map(pair => <NotchCard key={pair.id} title={pair.name} hint={t('notchShare.compare')}><output className="code">{pair.code}</output><div className="notchshare-actions"><button disabled={pair.confirmed} onClick={() => { void act('confirm_pair', { id: pair.id, accept: true }); }}>{pair.confirmed ? t('devicePair.waiting') : t('devicePair.same')}</button><button onClick={() => { void act('confirm_pair', { id: pair.id, accept: false }); }}>{t('devicePair.different')}</button></div></NotchCard>)}
          <LegacyDevicePairing nearby={state?.nearbyDevices} act={act} report={report}/>
        </div>}
        {view === 'sharing' && <SharingControls state={state} act={act} />}
        {view === 'remote' && <RemotePanel state={state} report={report} />}
        {view === 'files' && <>
          {pages(['send', 'incoming', 'history'], fileView, setFileView)}
          {fileView === 'send' && <NotchCard title={t('notchShare.send')} hint={t('notchShare.saveHint')}>
            <label className="settings-field"><span className="settings-field-label">{copy.choosePeer}</span><select className="settings-field-input" value={target} onChange={e => setPeer(e.target.value)}><option value="">{copy.choosePeer}</option>{peers.map(v => <option key={v.id} value={v.id}>{v.name} · {v.online ? copy.online : copy.offline}</option>)}</select></label>
            <button className="notchshare-drop" disabled={busy} onClick={() => { void choose(); }}>{drop.dragging ? t('notchShare.releaseFiles') : copy.drop}</button>
            {drop.offered && <p role="status">{t('notchShare.filesOffered')}</p>}
            {selection && <p>{selection.files.map(v => `${v.name} (${bytes(v.size)})`).join('、')}</p>}
            <div className="notchshare-actions"><button disabled={busy} onClick={() => { void choose(true); }}>{copy.folder}</button><button disabled={!selection || !target || busy} onClick={() => { void send(); }}>{busy ? states.preparing : copy.send}</button><button onClick={() => { void window.notchCandidate.openInbox().then(report); }}>{copy.inbox}</button></div>
          </NotchCard>}
          {fileView === 'incoming' && <div className="settings-cards">{!requests.length && <p>{t('notchShare.noIncoming')}</p>}{requests.map(v => <NotchCard key={v.id} title={v.names.join('、')} hint={bytes(v.total)}><div className="notchshare-actions"><button onClick={() => { void act('decide', { id: v.id, accept: true }); }}>{copy.accept}</button><button onClick={() => { void act('decide', { id: v.id, accept: false }); }}>{copy.decline}</button></div></NotchCard>)}</div>}
          {fileView === 'history' && <div className="settings-cards">{!state?.transfers.length && <p>{t('notchShare.noHistory')}</p>}{state?.transfers.slice(0, 20).map(v => <NotchCard key={v.id} title={v.names.join('、')} hint={`${states[v.state] || v.state} · ${bytes(v.done)} / ${bytes(v.total)}`}>
            {!done.has(v.state) && <><progress aria-label={states[v.state] || v.state} max={Math.max(1, v.total)} value={v.done} /><button onClick={() => { void act('cancel', { id: v.id }); }}>{copy.cancel}</button></>}
            {v.resumable && ['offered', 'transferring', 'retrying'].includes(v.state) && <button onClick={() => { void act('pause', { id: v.id }); }}>{copy.pause}</button>}
            {v.state === 'paused' && <p>{copy.pausedHint}</p>}{v.error && <p role="alert">{errorText(v.error)}</p>}
            {v.direction === 'receive' && v.state === 'completed' && v.destination && <button onClick={() => { void act('open_received', { id: v.id }); }}>{copy.openReceived}</button>}
          </NotchCard>)}</div>}
        </>}
        {(view === 'server' || view === 'requests') && <div data-module="server-ops">
          {!summary?.enabled ? <p>{t('notchShare.moduleOff')}</p> : props && <>
            {view === 'server' && pages(['status', 'connect'], serverView, setServerView)}
            {view === 'requests' ? <ServerRequests {...props} /> : serverView === 'connect' ? <ServerSettings {...props}><MonitorLink intro/></ServerSettings> : <ServerStatus view={server} now={Date.now()} />}
          </>}
          {(summary?.error || state?.modules?.error || state?.modules?.shortcutError) && <p role="alert">{errorText(summary?.error || state?.modules?.error || state?.modules?.shortcutError)}</p>}
        </div>}
      </div>
    </div>
  </div>;
}
