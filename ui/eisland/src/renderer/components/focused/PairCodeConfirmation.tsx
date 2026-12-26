/* eIsland · GPL-3.0-or-later. */
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {useTranslation} from 'react-i18next';
import type {CandidateState,PairCodeRequest,PairCodeDecision} from '@notchshare/../sdk/candidate';
import './devicePairCode.css';

export function PairCodeConfirmation({state}:{state:Pick<CandidateState,'pairCodeRequest'|'verificationOpen'>|null}){
  const request=state?.pairCodeRequest;
  return !state?.verificationOpen&&request?.id?<CurrentRequest key={request.id} request={request}/>:null;
}

function CurrentRequest({request}:{request:PairCodeRequest}){
  const {t,i18n}=useTranslation();
  const [busy,setBusy]=useState(false),[done,setDone]=useState(false),[error,setError]=useState('');
  const [now,setNow]=useState(Date.now);
  const dialog=useRef<HTMLDialogElement>(null),live=useRef(false),locked=useRef(false);
  const deadline=request.expires==null?null:request.expires*1000;
  const past=(time:number)=>deadline!==null&&(!Number.isFinite(deadline)||time>=deadline);
  const expired=error==='requestExpired'||past(now);
  useLayoutEffect(()=>{
    if(done)return;
    live.current=true;
    const node=dialog.current;
    node?.showModal();
    node?.querySelector<HTMLButtonElement>('[data-pair-decline]')?.focus({preventScroll:true});
    return ()=>{live.current=false;node?.close();};
  },[done]);
  useEffect(()=>{
    if(deadline===null||done||expired)return;
    const timer=setTimeout(()=>setNow(Date.now()),Math.min(2147483647,Math.max(0,deadline-Date.now())));
    return ()=>clearTimeout(timer);
  },[deadline,done,expired,now]);
  async function decide(accept:boolean){
    if(!live.current||locked.current||done)return;
    if(past(Date.now())||expired){setError('requestExpired');return;}
    locked.current=true;setBusy(true);setError('');
    try{
      const fields:PairCodeDecision={id:request.id,accept};
      const r=await window.notchCandidate.action('pair_code_decide',fields);
      if(!live.current)return;
      if(!r?.ok||r.result===false)throw Error(r?.error||'');
      setDone(true);
    }catch(e){
      if(!live.current)return;
      const code=e instanceof Error?e.message:'';
      setError(['pair_code_expired','pair_code_timeout','pair_code_request_expired','pair_code_request_missing','pair_code_missing','pair_code_not_found'].includes(code)?'requestExpired':
        code==='pair_code_storage'?'storage':code==='unknown_action'||code==='unsupported'?'unsupported':'decisionFailed');
    }finally{if(live.current){setBusy(false);locked.current=false;}}
  }
  if(done)return null;
  const switching=!!request.previousName;
  return <dialog ref={dialog} className="wi-pair-dialog" role="dialog" aria-modal="true" aria-labelledby="wi-pair-request-title" aria-describedby="wi-pair-request-description"
    data-pair-request={request.id} aria-busy={busy} onCancel={e=>{e.preventDefault();if(expired&&!busy)setDone(true);else void decide(false);}}>
    <h2 id="wi-pair-request-title">{t('devicePair.requestTitle',{name:request.name||t('devicePair.otherDevice')})}</h2>
    <p id="wi-pair-request-description">{switching?t('devicePair.requestSwitch',{name:request.previousName}):t('devicePair.requestAllow')}</p>
    {expired?<p data-pair-expired role="alert">{t('devicePair.requestExpired')}</p>:
      deadline!==null&&<p data-pair-deadline>{t('devicePair.requestDeadline',{time:new Date(deadline).toLocaleTimeString(i18n?.language)})}</p>}
    {error&&!expired&&<p data-pair-decision-error role="alert">{t('devicePair.'+error)}</p>}
    <div className="wi-pair-actions">
      <button type="button" data-pair-decline disabled={busy} onClick={()=>{if(expired)setDone(true);else void decide(false);}}>{t(expired?'devicePair.close':'devicePair.decline')}</button>
      <button type="button" data-pair-accept disabled={expired||busy} onClick={()=>void decide(true)}>{t(switching?'devicePair.switchConnect':'devicePair.allow')}</button>
    </div>
  </dialog>;
}
