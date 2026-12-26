import {useEffect,useRef,useState,type CSSProperties,type KeyboardEvent,type PointerEvent} from 'react';
import {errorText} from '@notchshare/candidate-text';
import {bounds,normalize,row,snap,step,valid,WIDTH,HEIGHT,LIMIT,type Tile,type Edge} from '../../../../../app/screen-layout.mjs';
import {Button,Icon,Row,Section,Toggle,platform,selected,tName,type Data} from './shared';
import {t} from './strings';
import './screen-layout.css';

type Draft={screens:Tile[];participants:string[]};
type Drag={id:string;pointer:number;x:number;y:number;scale:number;start:Tile;screens:Tile[]};
const keys:Record<string,Edge>={ArrowUp:'top',ArrowDown:'bottom',ArrowLeft:'left',ArrowRight:'right'};

function Access({data:{state,act}}:{data:Data}){
  const access=state.sharing?.permissions;
  const [checking,setChecking]=useState(false);
  const recheck=useRef(false);
  const refresh=async()=>{
    recheck.current=false;setChecking(true);
    try{await act('sharing_permissions');}finally{setChecking(false);}
  };
  useEffect(()=>{
    if(!access)return;
    const returned=()=>{if(recheck.current)void refresh();};
    window.addEventListener('focus',returned);
    return ()=>window.removeEventListener('focus',returned);
  },[!!access]);
  if(!access)return null;
  const rows=[['accessibility','macAx'],['input','macInput'],['screen','macScreen']] as const;
  const missing=rows.some(([key])=>!access[key]);
  const finder=<Button label="macFinder" data-reveal-app="" kind="link" onClick={()=>void act('sharing_permissions',{pane:'finder'})}/>;
  return <div className="macAccess" aria-busy={checking}>
    <Section title="macAccess">{!missing&&finder}<Button label="macCheck" icon="reset" disabled={checking} onClick={()=>void refresh()}/></Section>
    <div className="box">
      {rows.map(([key,label])=><Row key={key} title={t(label)} detail={t(key==='screen'?'macScreenReason':'macInputReason')}>
        {access[key]?<span className="pill good"><Icon id="ok"/>{t('macReady')}</span>:
          <Button label="macGrant" aria-label={t(label)+' · '+t('macGrant')} onClick={()=>{recheck.current=true;void act('sharing_permissions',{pane:key});}}/>}
      </Row>)}
      {missing&&<div className="macFind">
        <div><strong>{t('macFindTitle')}</strong>{finder}</div>
        <p>{t('macFindHint')} <code>~/Applications/NotchShare.app</code>{t('macFindOpen')}</p>
      </div>}
    </div>
    {access.error?<p role="alert">{errorText(access.error)}</p>:missing&&<p className="screenCaption">{t('macAccessHint')}</p>}
  </div>;
}

export default function ScreenLayout({data}:{data:Data}){
  const {state:s,pref:p,act}=data;
  const sharing=s.sharing, current=selected(s);
  const base=sharing?.screens??row([s.id,...s.peers.map(v=>v.id)].slice(0,LIMIT));
  const members=sharing?.participants??(current?[current.id]:[]);
  const ids=base.map(v=>v.id), peers=s.peers.filter(v=>ids.includes(v.id));
  const [edit,setEdit]=useState<Draft|null>(null),[saving,setSaving]=useState(false);
  const [chosen,focus]=useState(s.id),[status,say]=useState(''),[width,measure]=useState(590);
  const [ghost,setGhost]=useState<Tile|null>(null);
  const drag=useRef<Drag|null>(null), canvas=useRef<HTMLDivElement>(null);
  const stale=!!edit&&!valid(edit.screens,ids);
  const screens=edit&&!stale?edit.screens:base,participants=edit&&!stale?edit.participants:members;
  const paired=!!peers.length;
  const disabled=!sharing||saving||!!s.kvm?.active;
  const area=bounds(screens);
  const height=Math.min(340,Math.max(204,area.height+4));
  const scale=Math.min(1.06,Math.max(1,width-30)/area.width,(height-24)/area.height);
  const focused=ids.includes(chosen)?chosen:s.id;
  const number=(id:string)=>ids.indexOf(id)+1;
  const peer=(id:string)=>peers.find(v=>v.id===id);
  const label=(id:string)=>id===s.id?tName(s.name,p.showName,false):p.showName?peer(id)?.name||t('other'):t('other')+' '+number(id);
  const os=(id:string)=>platform(id===s.id?p.platform:peer(id)?.system?.platform);
  const on=(id:string)=>id===s.id||participants.includes(id);
  const available=(id:string)=>!!s.kvm?.enabled&&(sharing?.available?.includes(id)??s.kvm.peer===id);
  const reason=sharing?.reason, active=s.kvm?.active;
  const hint=active&&s.kvm?.target?t(s.kvm.direction==='send'?'screenUser':'screenTaken')+' '+label(s.kvm.target):
    s.kvm?.error?errorText(s.kvm.error):reason==='kvm_mac_input'?t('screenKvmMac'):
    reason==='kvm_choose'?t('screenChoose'):reason==='kvm_peer_pending'?t('screenWait'):
    reason?errorText(reason):t('screenLinkHint');

  useEffect(()=>{
    const root=canvas.current;
    if(!root)return;
    const resize=new ResizeObserver(entries=>measure(entries[0].contentRect.width));
    resize.observe(root);
    return ()=>resize.disconnect();
  },[paired]);
  const cancelDrag=()=>{drag.current=null;setGhost(null);};
  const reset=()=>{cancelDrag();setEdit(null);say('');};
  function change(next:Tile[],allowed=participants){
    const positions=normalize(next);
    const unchanged=JSON.stringify(positions)===JSON.stringify(normalize(base))&&
      allowed.length===members.length&&allowed.every(id=>members.includes(id));
    setEdit(unchanged?null:{screens:positions,participants:allowed});say('');
  }
  function down(e:PointerEvent<HTMLButtonElement>,tile:Tile){
    if(disabled||!e.isPrimary||e.button!==0)return;
    e.currentTarget.setPointerCapture(e.pointerId);
    focus(tile.id);
    drag.current={id:tile.id,pointer:e.pointerId,x:e.clientX,y:e.clientY,scale,start:tile,screens};
  }
  function position(e:PointerEvent<HTMLButtonElement>){
    const d=drag.current;
    if(!d||d.pointer!==e.pointerId||Math.hypot(e.clientX-d.x,e.clientY-d.y)<4)return null;
    return {id:d.id,x:d.start.x+(e.clientX-d.x)/d.scale,y:d.start.y+(e.clientY-d.y)/d.scale};
  }
  function up(e:PointerEvent<HTMLButtonElement>){
    const d=drag.current,at=position(e);cancelDrag();
    if(d&&at&&!disabled)change(snap(d.screens,d.id,at.x,at.y));
  }
  function key(e:KeyboardEvent<HTMLButtonElement>,id:string){
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();reset();return;}
    if(disabled||!keys[e.key])return;
    e.preventDefault();e.stopPropagation();focus(id);change(step(screens,id,keys[e.key]));
  }
  async function save(){
    if(!edit||stale||disabled)return;
    setSaving(true);
    try{
      const value=await act('sharing_arrange',{screens:edit.screens,participants:edit.participants});
      if(value){setEdit(null);say('screenNew');}
    }finally{setSaving(false);}
  }
  function style(tile:Tile):CSSProperties {
    return {left:(width-area.width*scale)/2+(tile.x-area.x)*scale+3,
      top:(height-area.height*scale)/2+(tile.y-area.y)*scale+3,
      width:WIDTH*scale-6,height:HEIGHT*scale-6,'--screen-scale':scale} as CSSProperties;
  }
  const preview=ghost?snap(screens,ghost.id,ghost.x,ghost.y).find(v=>v.id===ghost.id):null;
  return <>
    <div className="box screenSet" data-draft={!!edit||!!ghost} aria-busy={saving}>
      <Row title={t('screenSharing')} detail={paired?hint:t('screenNone')} icon="keyboard">
        {active&&<Button label="stop" onClick={()=>void act('kvm_leave')}/>}
        <Toggle label="keyboard" disabled={!sharing||!paired||saving} on={!!sharing?.keyboard}
          change={enabled=>void act('kvm_config',{enabled})}/>
      </Row>
      {paired&&<>
        <div className="screenTitle"><strong>{t('screenArrange')}</strong><span className="spacer"/>
          <Button kind="link" label="screenArrangeFlat" disabled={disabled} onClick={()=>change(row(ids))}/>
        </div>
        <p className="screenCaption" id="arrange-help">{t('screenArrangeHelp')} {t('screenArrangeKeys')}</p>
        <div className="screenGrid" role="group" aria-label={t('screenArrange')} ref={canvas}
          style={{height}} data-small={scale<.56} data-moving={!!ghost}>
          {preview&&<div className="landing" style={style(preview)}/>}
          {screens.map(tile=>{
            const id=tile.id,moving=ghost?.id===id;
            const name=label(id)+' · '+os(id);
            return <button type="button" key={id} className="monitorTile" data-local={id===s.id} data-screen={number(id)}
              data-chosen={focused===id} data-on={on(id)} data-moving={moving} style={style(moving?ghost:tile)}
              aria-label={number(id)+' · '+name} aria-describedby="arrange-help" title={name}
              onFocus={()=>focus(id)} onKeyDown={e=>key(e,id)} disabled={disabled}
              onPointerDown={e=>down(e,tile)} onPointerMove={e=>{if(drag.current)setGhost(position(e));}}
              onPointerUp={up} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag}>
              <b>{number(id)}</b><span>{label(id)}</span>
              {id===s.id?<em>{t('local')}</em>:<i className={'pip '+(peer(id)?.online?'':'gray')}/>}
            </button>;
          })}
        </div>
        <div className="screenLegend"><Icon id="computer"/><strong>{number(focused)||1}</strong>
          <span className="ellipsis">{label(focused)} · {os(focused)}</span><span className="spacer"/>
          {s.peers.length>=LIMIT&&<small>{t('screenLimit')}</small>}
        </div>
        {peers.map(v=>{
          const enabled=on(v.id);
          const detail=!enabled?'screenOff':!v.online?'offline':v.path!=='direct'?'screenLocalOnly':!sharing?.keyboard?'paused':
            !members.includes(v.id)?'screenPending':available(v.id)?'screenReady':'screenWait';
          return <div key={v.id} className="row">
            <span className="screenIndex">{number(v.id)}</span>
            <div className="copy"><strong className="ellipsis">{label(v.id)}</strong><small>{os(v.id)} · {t(detail)}</small></div>
            <button type="button" role="switch" className="switch" aria-checked={enabled}
              aria-label={t('allowInput')+' · '+label(v.id)} disabled={disabled}
              onClick={()=>change(screens,enabled?participants.filter(x=>x!==v.id):[...participants,v.id])}/>
          </div>;
        })}
        <div className="screenControls">
          <span role="status">{t(stale?'screenPeerLost':edit?'screenPending':status||'screenElsewhere')}</span>
          <span className="spacer"/>
          {edit&&<Button label="cancel" disabled={saving} onClick={reset}/>}
          <Button kind={edit?'primary':'btn'} label="screenApply" disabled={!edit||stale||disabled} onClick={()=>void save()}/>
        </div>
      </>}
    </div>
    <Access data={data}/>
  </>;
}
