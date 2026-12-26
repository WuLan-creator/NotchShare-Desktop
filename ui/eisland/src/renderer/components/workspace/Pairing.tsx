import {useTranslation} from 'react-i18next';
import {useState} from 'react';
import {PairCodeConnect,PairCodeDisclosure,disclosureKey} from '../focused/DevicePairCode';
import {t} from './strings';
import {type Data,Button,Row,Section,route,tName} from './shared';
export default function Pairing({data}:{data:Data}){
  const {state:s,act,report,pref}=data;
  const {t:tr}=useTranslation();
  const [method,choose]=useState<'code'|'lan'|'tail'>('lan');
  const ts=s.tailscale;
  const active=ts&&['checking','download','install','login'].includes(ts.state);
  const fault=(error:string)=>{
    const kind=['missing','unsupported','download','integrity','installer','login','listener','changed','approval','storage','offline'].includes(error)?error:'unverified';
    return tr('pairMethods.errors.'+kind);
  };
  const [ticket,setTicket]=useState(''),[invite,setInvite]=useState(''),[copied,setCopied]=useState(false);
  const [revoke,setRevoke]=useState(''),[busy,setBusy]=useState(''),[number,setNumber]=useState(false);
  const peers=s.peers??[],nearby=(s.nearbyDevices||[]).filter(d=>!peers.some(p=>p.id===d.id));
  const request=async(name:string,fields:Record<string,unknown>={})=>{
    if(busy)return;
    setBusy(name);
    try{return await act<{ticket?:string}>(name,fields);}finally{setBusy('');}
  };
  return <div className="pairBody" data-draft={!!(busy||revoke||invite||ticket||number||s.pairs.length||s.pairCodeRequest)}>
    {s.pairs.map(pair=><div className="box pairMatch" key={pair.id}>
      <h3>{pair.name}</h3><p>{t('pairAsk')}</p><output className="code">{pair.code}</output>
      <div className="flex"><Button label="mismatch" disabled={!!busy} onClick={()=>void request('confirm_pair',{id:pair.id,accept:false})}/>
        <Button kind="primary" disabled={pair.confirmed||!!busy} label={pair.confirmed?'waiting':'match'} onClick={()=>void request('confirm_pair',{id:pair.id,accept:true})}/></div>
    </div>)}
    <div className="pairMethods" role="group" aria-label={tr('pairMethods.title')}>
      {(['code','lan','tail'] as const).map(k=><button type="button" aria-pressed={method===k} key={k} onClick={()=>{
        if(k===method)return;
        setInvite('');setTicket('');setCopied(false);setNumber(false);choose(k);
      }}>{tr('pairMethods.'+k)}</button>)}
    </div>
    {method==='code'&&<><p className="pairHint">{tr('pairMethods.explainCode')}</p>
    <details className="box below" open onToggle={e=>{if(!e.currentTarget.open){setTicket('');setInvite('');setCopied(false);}}}>
      <summary>{t('invite')}</summary><div className="stack">
        <Button icon="link" label="newInvite" disabled={!!busy} onClick={async()=>{const r=await request('invite');setCopied(false);setInvite(r?.ticket||'');}}/>
        {invite&&<><textarea rows={2} aria-label={t('invite')} readOnly value={invite} onFocus={e=>e.target.select()}/>
          <Button label={copied?'copied':'copy'} onClick={async()=>{try{await navigator.clipboard.writeText(invite);setCopied(true);}catch{report({ok:false,error:'operation_failed',result:null});}}}/></>}
        <textarea rows={2} autoComplete="off" spellCheck="false" placeholder={t('paste')} aria-label={t('paste')} value={ticket} onChange={e=>setTicket(e.target.value)}/>
        <Button kind="primary" label="join" disabled={!!busy||!ticket.trim()} onClick={()=>{const input=ticket.trim();setTicket('');void request('join',{ticket:input});}}/>
      </div>
    </details>
    <details className="box below" onToggle={e=>setNumber(e.currentTarget.open)}>
      <summary>{t('switchPair')}</summary>
      {number&&<div className="legacy pairNumbers"><p className="note">{t('switchWarn')}</p>
        <div className="wi-device-pairing"><section className="settings-card wi-pair-local"><PairCodeDisclosure key={disclosureKey(s)}/></section>
        <PairCodeConnect currentPeer={peers.find(p=>p.online)??peers[0]}/></div>
      </div>}
    </details>
    </>}
    {method==='tail'&&<div className="box tailCard">
      <div className="tailIntro">
        <div className="tailMark" aria-hidden="true">{Array.from({length:9},(_,i)=><i key={i}/>)}</div>
        <div><h3>Tailscale</h3><p>{tr('pairMethods.explainTail')}</p></div>
      </div>
      <div className="tailState" role="status" aria-live="polite" data-live={ts?.state==='running'}>
        <strong>{!s.persistent?tr('pairMethods.errors.storage'):!ts?.supported?tr('pairMethods.errors.unsupported'):ts.error?fault(ts.error):tr('pairMethods.phase.'+ts.state)}</strong>
        {ts?.channel&&<span>{ts.channel.toUpperCase()}</span>}
      </div>
      {ts?.links.map(link=>{
        const device=peers.find(p=>p.id===link.peer);
        return device&&<Row key={link.peer} icon="computer" title={tName(device.name,pref.showName)}
          detail={tr('pairMethods.route.'+link.route)+' · '+route(device)}/>;
      })}
      {ts?.state==='running'&&!ts.links.length&&<p>{tr('pairMethods.look')}</p>}
      <div className="tailActions">
        {ts?.supported&&!active&&<Button kind="primary" disabled={!!busy||!s.persistent} onClick={()=>void request(ts.enabled&&ts.state==='running'?'tailscale_refresh':'tailscale_enable')}>
          {tr(ts.enabled&&ts.state==='running'?'pairMethods.refresh':'pairMethods.enable')}</Button>}
        {(ts?.enabled||active)&&<Button disabled={!!busy} onClick={()=>void request('tailscale_disable')}>{active?t('cancel'):tr('pairMethods.disable')}</Button>}
        {ts&&!active&&<Button kind="link" disabled={!!busy} onClick={()=>void request('tailscale_help')}>{tr('pairMethods.help')}</Button>}
      </div>
      <p>{tr('pairMethods.boundary')}</p>
    </div>}
    {method==='lan'&&<><Section title="nearby"/><div className="box">
      {nearby.length?nearby.map(d=><Row key={d.id} title={d.name} icon="computer">
        <Button label="pair" icon="plus" kind="primary" disabled={!!busy||s.pairs.some(p=>p.peer===d.id)} onClick={()=>void request('pair_nearby',{peer:d.id})}/>
      </Row>):<Row title={t('noNearby')} detail={t('nearbyNote')} icon="devices"/>}
    </div></>}
    {peers.length>0&&<><Section title="paired"/><div className="box">{peers.map(v=><div key={v.id}>
      <Row title={tName(v.name,pref.showName)} detail={route(v)} icon="computer">
        <Button kind="link bad" label="revoke" disabled={!!busy} onClick={()=>setRevoke(v.id)}/>
      </Row>
      {v.id===revoke&&<div className="note"><p>{t('revokeWarn')}</p><div className="actions">
        <Button label="cancel" onClick={()=>setRevoke('')}/><Button label="revokeQuestion" kind="btn bad" disabled={!!busy} onClick={()=>void request('revoke',{peer:v.id})}/>
      </div></div>}
    </div>)}</div></>}
  </div>;
}
