import React,{useEffect,useRef,useState} from 'react';
import type {CandidateState,WidgetState} from '../sdk/candidate';
import {widgetLabels as w} from './candidate-text';
import {Icon,type IconName} from './icons';
const sdk=window.notchCandidate;
export function useClock(){const [now,set]=useState(Date.now());useEffect(()=>{const t=setInterval(()=>set(Date.now()),1000);return()=>clearInterval(t);},[]);return now;}
export function timeText(now:number){return new Date(now).toLocaleTimeString(w.locale,{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});}
export function timerText(ms:number){const s=Math.max(0,Math.ceil(ms/1000));return `${Math.floor(s/60).toString().padStart(2,'0')}:${(s%60).toString().padStart(2,'0')}`;}
export function activity(state:CandidateState|null,now:number):{kind:string;icon:IconName;label:string;value:string}|null{
  if(state?.modules?.urgent)return {kind:'verification',icon:'server',label:w.pending,value:String(state.modules.urgent)};
  const pending=(state?.remote?.incoming||[]).filter(v=>v.state==='waiting').length+(state?.remote?.host?.pending.length||0)+(state?.remote?.credential?1:0);
  if(pending)return {kind:'approval',icon:'remote',label:w.requests,value:String(pending)};
  if(state?.remote?.controller&&state.remote.controller.state!=='ended')return {kind:'remote',icon:'remote',label:w.remote,value:''};
  if(state?.kvm?.active)return {kind:'sharing',icon:'keyboard',label:w.sharing,value:''};
  const transfers=(state?.transfers||[]).filter(v=>['preparing','transferring','retrying'].includes(v.state))||[];
  if(transfers.length){const total=transfers.reduce((n,v)=>n+v.total,0),done=transfers.reduce((n,v)=>n+v.done,0);return {kind:'transfer',icon:'files',label:w.transfer,value:total?`${Math.min(100,Math.round(done/total*100))}%`:'…'};}
  const incoming=(state?.transfers||[]).filter(v=>v.direction==='receive'&&v.state==='offered').length||0;
  if(incoming)return {kind:'incoming',icon:'files',label:w.waiting,value:String(incoming)};
  const timer=state?.widgets?.timer;if(timer?.deadline&&timer.deadline>now)return {kind:'timer',icon:'clock',label:w.timer,value:timerText(timer.deadline-now)};
  if(timer?.completed)return {kind:'timer-done',icon:'clock',label:w.done,value:''};
  return null;
}
export function Glance({state,now}:{state:CandidateState|null;now:number}){
  const current=activity(state,now),servers=state?.modules?.views['server-ops']?.servers||[],online=(state?.peers||[]).filter(v=>v.online).length||0;
  const resource=servers.find(v=>v.allowed&&v.online&&['ok','partial'].includes(v.telemetry?.status||''))?.telemetry?.sample;
  const disk=resource?.disks.find(v=>v.mount==='/')||resource?.disks[0];
  return <span className="glance" data-activity={current?.kind||'idle'}><time className="glance-clock">{timeText(now)}</time><span className="glance-divider"/>{current?<span className="glance-activity"><Icon name={current.icon}/><span>{current.label}</span><b>{current.value}</b></span>:resource?.memory?.used_percent!==null&&resource?.memory?.used_percent!==undefined?<><span className="glance-badge" data-state={resource.memory.used_percent>=90?'warning':'online'} title={w.server+' · '+w.memory}><Icon name="server"/>{w.memory} {Math.round(resource.memory.used_percent)}%</span><span className="glance-badge" title={w.server+' · '+w.disk}>{w.disk} {disk?.used_percent===null||disk?.used_percent===undefined?'—':Math.round(disk.used_percent)+'%'}</span></>:<><span className="glance-badge" data-state={online?'online':'offline'} title={`${w.computer} · ${online} ${w.online}`}><Icon name="devices"/>{online}</span><span className="glance-badge" data-state={servers.some(v=>v.online&&v.allowed)?'online':'offline'} title={`${w.server} · ${servers.filter(v=>v.allowed&&v.online).length}/${servers.filter(v=>v.allowed).length}`}><Icon name="server"/>{servers.filter(v=>v.allowed&&v.online).length}<small>/{servers.filter(v=>v.allowed).length}</small></span></>}</span>;
}
export function useWidgets(state:CandidateState|null){
  const [note,setNote]=useState(''),[timer,setTimer]=useState<WidgetState['timer']>({deadline:0,remaining:25*60000,completed:false}),[status,setStatus]=useState(''),[error,setError]=useState('');
  const loaded=useRef(false),saved=useRef(''),latest=useRef(note);latest.current=note;
  async function save(fields:Partial<WidgetState>){try{const r=await sdk.action<WidgetState>('widgets_save',fields);if(!r.ok)throw Error();if(fields.note!==undefined){saved.current=fields.note;setStatus(w.saved);}if(fields.timer)setTimer(r.result.timer);setError('');}catch{setError(w.storageError);}}
  useEffect(()=>{if(!loaded.current&&state?.widgets){loaded.current=true;saved.current=state.widgets.note;setNote(state.widgets.note);setTimer(state.widgets.timer);if(state.widgets.error)setError(w.storageError);}},[state?.widgets]);
  useEffect(()=>{if(!loaded.current||note===saved.current)return;setStatus(w.saving);const t=setTimeout(()=>void save({note}),450);return()=>clearTimeout(t);},[note]);
  useEffect(()=>{if(state?.widgets?.timer)setTimer(state.widgets.timer);},[state?.widgets?.timer.deadline,state?.widgets?.timer.completed]);
  useEffect(()=>()=>{if(loaded.current&&latest.current!==saved.current)void sdk.action('widgets_save',{note:latest.current});},[]);
  return {note,setNote,timer,status,error,save};
}
export function Calendar({now}:{now:number}){
  const [offset,setOffset]=useState(0),today=new Date(now),month=new Date(today.getFullYear(),today.getMonth()+offset,1),first=(month.getDay()+6)%7,days=new Date(month.getFullYear(),month.getMonth()+1,0).getDate();
  return <article className="widget-calendar surface"><div className="heading"><button className="icon-button" aria-label={w.previousMonth} onClick={()=>setOffset(offset-1)}>‹</button><strong>{month.toLocaleDateString(w.locale,{year:'numeric',month:'long'})}</strong><button className="icon-button" aria-label={w.nextMonth} onClick={()=>setOffset(offset+1)}>›</button></div><div className="calendar-grid" role="grid" aria-label={w.clock}>{w.week.map(v=><span className="weekday" role="columnheader" key={v}>{v}</span>)}{Array.from({length:first},(_,i)=><span key={'blank'+i}/>)}{Array.from({length:days},(_,i)=><span role="gridcell" key={i} aria-current={offset===0&&i+1===today.getDate()?'date':undefined}>{i+1}</span>)}</div></article>;
}
export function ToolsPanel({model,now}:{model:ReturnType<typeof useWidgets>;now:number}){
  const {note,setNote,timer,status,error,save}=model,remaining=timer.deadline?Math.max(0,timer.deadline-now):timer.remaining;
  return <section className="stack widget-tools" data-view="widgets"><Calendar now={now}/><article className="surface timer-widget"><div className="heading"><strong>{w.timer}</strong><select aria-label={w.minutes} value={[15,25,45,60].includes(timer.remaining/60000)?timer.remaining/60000:''} onChange={e=>void save({timer:{deadline:0,remaining:Number(e.target.value)*60000,completed:false}})}><option value="" disabled>—</option>{[15,25,45,60].map(v=><option key={v} value={v}>{v} {w.minutes}</option>)}</select></div><output className="timer-value" aria-label={w.remaining}>{timerText(remaining)}</output>{timer.completed&&<p role="status">{w.done}</p>}<div className="row"><button className="primary" onClick={()=>void save({timer:timer.deadline?{deadline:0,remaining,completed:false}:{deadline:now+(remaining||25*60000),remaining:remaining||25*60000,completed:false}})}>{timer.deadline?w.pause:w.start}</button><button onClick={()=>void save({timer:{deadline:0,remaining:25*60000,completed:false}})}>{w.reset}</button></div></article><article className="surface"><div className="heading"><strong>{w.notes}</strong><span className="muted" role="status">{status}</span></div><textarea className="note-editor" aria-label={w.notes} placeholder={w.noteHint} maxLength={4000} rows={4} value={note} onChange={e=>setNote(e.target.value)} onBlur={()=>{if(note)void save({note});}}/><p className="muted">{w.localOnly}</p></article>{error&&<p className="error" role="alert">{error}</p>}</section>;
}
