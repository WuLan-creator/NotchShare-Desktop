import {useState,useEffect,useRef} from 'react';
import type {ModuleUIProps} from '../../../ui/sdk/candidate';
import {moduleLabels as t} from '../../../ui/island/candidate-text';

export function Settings({summary,view,sdk,report,standalone=false,children}:React.PropsWithChildren<ModuleUIProps>){
  const [ticket,setTicket]=useState(''),[busy,setBusy]=useState(false);
  const permissions:Record<string,string>={'mod.server-ops':t.permissionServerOps,'net.peer':t.permissionNetwork,notify:t.permissionNotify,hotkey:t.permissionHotkey,settings:t.permissionSettings};
  async function act(name:string,data:Record<string,unknown>){
    setBusy(true);
    try{const r=await sdk.action('module_action',{module:summary.id,name,data});report(r.ok?'':r.error||'module_failed');return r.ok;}
    catch{report('module_unavailable');return false;}finally{setBusy(false);}
  }
  const pending=useRef<HTMLDivElement>(null);
  const pairing=view?.pairs[0]?.id;
  useEffect(()=>{if(pairing)pending.current?.scrollIntoView({block:'nearest'});},[pairing]);
  const Container=standalone?'div':'details';
  return <Container className="module-settings">{!standalone&&<summary>{t.settings}</summary>}
    {summary.enabled&&!!view?.pairs.length&&<div ref={pending} data-server-pairing aria-live="polite">
      {view.pairs.map(pair=><article className="incoming" key={pair.id}>
        <strong>{t.pairCode} · {pair.name}</strong><output className="code">{pair.code}</output>
        <div className="row"><button data-pair-confirm disabled={busy||!pair.code} onClick={()=>act('pair_confirm',{id:pair.id,accept:true})}>{t.same}</button><button disabled={busy} onClick={()=>act('pair_confirm',{id:pair.id,accept:false})}>{t.different}</button></div>
        <p>{t.pairHint}</p>
      </article>)}
    </div>}
    {children}
    <p>{t.permissions}：{summary.permissions.map(p=>permissions[p]||t.permissionUnknown).join('、')||t.revoked}</p>
    <p className="muted">{t.scope}</p>
    {summary.enabled&&<>
      {!view?.servers.length&&<p>{t.noServers}</p>}
      <details><summary>{t.invitation}</summary><form onSubmit={async e=>{e.preventDefault();if(await act('pair_join',{ticket:ticket.trim()}))setTicket('');}}>
        <label>{t.invitation}<textarea value={ticket} maxLength={8192} rows={3} autoComplete="off" spellCheck={false} onChange={e=>setTicket(e.target.value)} onFocus={()=>sdk.inputFocus(true)} onBlur={()=>sdk.inputFocus(false)}/></label>
        <button type="submit" disabled={busy||!ticket.trim()}>{t.join}</button>
      </form></details>
      {!!view?.servers.length&&<h3>{t.servers}</h3>}
      {view?.servers.map(server=><div className="device" key={server.id}>
        <span className={server.online?'dot online':'dot'} aria-hidden="true"/><div><strong>{server.name}</strong><p>{server.online?t.online:t.offline} · {server.allowed?t.allowed:t.revoked}</p></div>
        <button disabled={busy} onClick={()=>act('revoke',{server:server.id})}>{t.revoke}</button>
      </div>)}
    </>}
  </Container>;
}
