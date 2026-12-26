/* eIsland · GPL-3.0-or-later. */
/** Network and offline previews are deliberately separate capabilities. */
import {useRef,useState,type ReactNode} from 'react';
import {useTranslation} from 'react-i18next';
import type {MonitorConnection,MonitorSnapshot,Response} from '@notchshare/../sdk/candidate';
import {MetricPicker,Observation,Readings} from './MonitorReadings';
import {demoEndpoints,example,failureKey,isReference} from './monitorView';
import connectionSchema from '../../../../../app/monitor-connection-v1.schema.json?raw';
import schemaText from '../../../../../app/monitor-v1.schema.json?raw';

type Mode='endpoint'|'manifest'|'offline';
type Transport=MonitorConnection['transport'];
const manifestExample={schema:'notchshare.connection.v1',transport:'mcp',endpoint:'https://status.example.org/mcp'};
const command='node examples/monitor-provider/server.cjs --demo';
function unwrap<T>(r:Response<T>) {if(!r.ok)throw Error(r.error||'operation_failed');return r.result;}

export function DeveloperBrief({children}:{children:ReactNode}) {
  const {t}=useTranslation(),[message,setMessage]=useState('');
  const [sample]=useState(()=>JSON.stringify(example(Date.now()),null,2));
  const manifest=JSON.stringify(manifestExample,null,2);
  const brief=[t('monitor.brief'),t('monitor.rules'),manifest,connectionSchema,schemaText,sample,t('monitor.manualDemo'),command,...Object.values(demoEndpoints)].join('\n\n');
  return <><div className="monitor-quick-actions">{children}
    <button type="button" data-monitor-copy onClick={async()=>{
      try{setMessage(await window.api.clipboardWriteText(brief)?'monitor.copied':'monitor.copyFailed');}
      catch{setMessage('monitor.copyFailed');}
    }}>{t('monitor.copy')}</button></div>
    {message&&<p role="status">{t(message)}</p>}
    <details className="monitor-brief"><summary>{t('monitor.developer')}</summary>
    <p>{t('monitor.brief')}</p><p>{t('monitor.rules')}</p>
    <details><summary>{t('monitor.schema')}</summary><pre>{manifest}</pre><pre>{connectionSchema}</pre><pre>{schemaText}</pre><pre>{sample}</pre></details>
    <p>{t('monitor.manualDemo')}</p><pre>{[command,...Object.values(demoEndpoints)].join('\n')}</pre>
  </details></>;
}
export function MonitorSetup({now,hasSources,children}:{now:number;hasSources:boolean;children?:ReactNode}) {
  const {t}=useTranslation(), api=window.notchCandidate?.monitorSources;
  const [mode,setMode]=useState<Mode>('manifest'),[transport,setTransport]=useState<Transport>('mcp');
  const [endpoint,setEndpoint]=useState(''),[manifest,setManifest]=useState(''),[raw,setRaw]=useState('');
  const [snap,setSnap]=useState<MonitorSnapshot|null>(null),[accepted,setAccepted]=useState<MonitorConnection|null>(null);
  const [ids,setIds]=useState<string[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [adding,setAdding]=useState(false),[saved,setSaved]=useState(false);
  const showForm=adding||!hasSources;
  const secret=useRef<HTMLInputElement>(null);
  function clearSecret(){if(secret.current)secret.current.value='';}
  function invalidate(clear=true){setSnap(null);setAccepted(null);setIds([]);setError('');if(clear)clearSecret();}
  function connection():MonitorConnection {
    if(mode==='manifest'){
      try{return JSON.parse(manifest);}catch{throw Error('invalid_connection');}
    }
    return {schema:'notchshare.connection.v1',endpoint:endpoint.trim(),transport};
  }
  let draft:MonitorConnection|null=null;
  try{draft=mode==='offline'?null:connection();}catch{/* The main process validates when the user previews. */}
  const local=!!draft&&isReference(draft);
  const allowSecret=typeof draft?.endpoint==='string'&&draft.endpoint.startsWith('https://');
  async function perform(fn:()=>Promise<void>){
    if(busy)return;
    setBusy(true);setError('');
    try{await fn();}catch(e){setError(failureKey(e instanceof Error?e.message:undefined));}
    finally{setBusy(false);}
  }
  async function preview(startDemo=false){
    invalidate(startDemo);
    if(!api)throw Error('operation_failed');
    if(mode==='offline'&&!startDemo){setSnap(unwrap(await api.offline(raw)));return;}
    const c=startDemo?unwrap(await api.demo()):connection();
    if(startDemo){setMode('endpoint');setTransport(c.transport);setEndpoint(c.endpoint);setManifest('');}
    const result=unwrap(await api.preview(c,startDemo||!allowSecret?'':secret.current?.value||''));
    setAccepted(c);setSnap(result);setIds(result.items.map(i=>i.id));
  }
  return <div data-monitor-setup>
    <DeveloperBrief><button type="button" data-monitor-demo disabled={busy||!api} onClick={()=>{
      setAdding(true);setSaved(false);return perform(()=>preview(true));
    }}>{t('monitor.demo')}</button></DeveloperBrief>
    {busy&&<p role="status">{t('monitor.checking')}</p>}
    {(!api||error)&&<p role="alert" data-monitor-error>{t(error||failureKey())}</p>}
    <small>{t('monitor.temporary')}</small>
    {saved&&hasSources&&<p role="status">{t('monitor.saved')}</p>}
    {hasSources&&<button type="button" disabled={busy} data-monitor-add-source aria-expanded={adding} onClick={()=>{
      invalidate();setSaved(false);setAdding(!adding);setMode('manifest');
    }}>{t(adding?'monitor.close':'monitor.addSource')}</button>}
    {!showForm&&children}
    {showForm&&<fieldset disabled={busy||!api} className="monitor-controls monitor-setup settings-card">
      <legend>{t('monitor.addSource')}</legend>
      {snap&&<section className="monitor-preview" data-monitor-result aria-label={t('monitor.preview')}>
        <strong>{mode==='offline'?t('monitor.offlinePreview'):t('monitor.preview')} · {snap.title}</strong>
        {accepted&&<p>{isReference(accepted)&&t('monitor.local')+' · '}{accepted.transport.toUpperCase()} · {accepted.endpoint}</p>}
        <Observation snapshot={snap} now={now}/>
        {snap.items.length?<Readings items={snap.items}/>:<p>{t('monitor.emptySnapshot')}</p>}
        {accepted&&!!snap.items.length&&<MetricPicker ids={ids} items={snap.items} change={setIds}/>}
      </section>}
      {mode!=='offline'&&snap&&<button type="button" data-monitor-save disabled={!snap||!accepted} onClick={()=>perform(async()=>{
        if(!api||!accepted||!snap)return;
        try{unwrap(await api.add(accepted,allowSecret?secret.current?.value||'':'',ids));}
        catch(e){invalidate(false);throw e;}
        invalidate();setEndpoint('');setManifest('');setMode('manifest');setSaved(true);setAdding(false);
      })}>{t('monitor.save')}</button>}
      <details open={!snap}><summary>{t('monitor.method')}</summary>
      <p>{t('monitor.intro')}</p>
      <label>{t('monitor.method')}<select data-monitor-mode value={mode} onChange={e=>{invalidate();setMode(e.target.value as Mode);}}>
        {(['endpoint','manifest','offline'] as const).map(m=><option value={m} key={m}>{t('monitor.mode.'+m)}</option>)}
      </select></label>
      {mode==='manifest'&&<button type="button" data-monitor-manual onClick={()=>{invalidate();setMode('endpoint');}}>{t('monitor.mode.endpoint')}</button>}
      {mode==='endpoint'&&<>
        <label>{t('monitor.transport')}<select data-monitor-transport value={transport} onChange={e=>{invalidate();setTransport(e.target.value as Transport);}}>
          <option value="mcp">MCP</option><option value="json">JSON</option></select></label>
        <label>{t('monitor.endpoint')}<input type="url" data-monitor-endpoint autoComplete="off" spellCheck={false} maxLength={1024}
          value={endpoint} placeholder="https://status.example.org/mcp" onChange={e=>{invalidate();setEndpoint(e.target.value);}}/></label>
      </>}
      {mode==='manifest'&&<label>{t('monitor.manifest')}<textarea data-monitor-manifest maxLength={8192} rows={3} spellCheck={false} autoComplete="off"
        value={manifest} onChange={e=>{invalidate();setManifest(e.target.value);}}/></label>}
      {mode==='offline'?<>
        <p>{t('monitor.offlineHint')}</p>
        <button type="button" data-monitor-example onClick={()=>{invalidate();setRaw(JSON.stringify(example(Date.now()),null,2));}}>{t('monitor.example')}</button>
        <label>{t('monitor.file')}<input type="file" accept=".json,application/json" onChange={async e=>{
          const file=e.target.files?.[0];e.target.value='';if(!file)return;
          invalidate();setRaw('');await perform(async()=>{if(file.size>131072)throw Error('invalid_snapshot');setRaw(await file.text());});
        }}/></label>
        <label>{t('monitor.snapshot')}<textarea data-monitor-snapshot rows={4} maxLength={131072} autoComplete="off" spellCheck={false}
          value={raw} onChange={e=>{invalidate();setRaw(e.target.value);}}/></label>
      </>:<>
        <p>{t(local?'monitor.local':'monitor.publicHint')}</p>
        {allowSecret&&<details><summary>{t('monitor.token')}</summary><label>{t('monitor.tokenLabel')}<input ref={secret} data-monitor-token type="password" autoComplete="off" spellCheck={false}
          maxLength={4096} onChange={()=>invalidate(false)}/></label></details>}
      </>}
      <div className="notchshare-actions">
        <button type="button" data-monitor-preview disabled={mode==='offline'?!raw.trim():mode==='manifest'?!manifest.trim():!endpoint.trim()}
          onClick={()=>perform(()=>preview())}>{t(mode==='offline'?'monitor.offlinePreview':'monitor.preview')}</button>
      </div>
      </details>
    </fieldset>}
    {showForm&&children}
  </div>;
}
