/* eIsland - https://github.com/JNTMTMTM/eIsland
 * Copyright (C) 2026 JNTMTMTM and pyisland.com. GPL-3.0-or-later.
 */
/** @file WebsiteConnections.tsx @description Desktop website connections and manual task handling. @author 鸡哥 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CandidateSDK, Response, SiteV2Option, SiteV2Preview, SiteV2Source, SiteV2Task, SiteV2View } from '@notchshare/../sdk/candidate';

type Action = CandidateSDK['action'];
type TaskCommand = {option:string;confirmed?:true} | {answer:string} | {refresh:true};
const previewLabels = {
  ok:'siteV2.previewStatus.ok',warning:'siteV2.previewStatus.warning',
  error:'siteV2.previewStatus.error',unknown:'siteV2.previewStatus.unknown',
};
const availabilityLabels = {
  online:'siteV2.availability.online',unconfirmed:'siteV2.availability.unconfirmed',auth:'siteV2.availability.auth',
};
const receiptLabels: Record<string,string> = {
  accepted: 'siteV2.receipt.accepted',
  rejected: 'siteV2.receipt.rejected',
  refreshed: 'siteV2.receipt.refreshed',
  expired: 'siteV2.receipt.expired',
  handled_elsewhere: 'siteV2.receipt.handled_elsewhere',
};
const dateText = (time: number) => new Date(time).toLocaleString();

function useSiteRequest() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function run<T>(request: () => Promise<Response<T>>, receive?: (result: T) => boolean | void) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const response = await request();
      if (!response.ok || receive?.(response.result) === false) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, failed, run, clearError: () => setFailed(false) };
}

function ConnectWebsite({ action }: { action: Action }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [endpoint, setEndpoint] = useState('');
  const [code, setCode] = useState('');
  const [canAct, setCanAct] = useState(false);
  const [preview, setPreview] = useState<SiteV2Preview>();
  const { busy, failed, run, clearError } = useSiteRequest();
  function close() {
    setOpen(false);
    setEndpoint('');
    setCode('');
    setCanAct(false);
    setPreview(undefined);
    clearError();
  }
  if (!open) return <div className="settings-card wi-site-issue">
    <strong>{t('siteV2.setup')}</strong><p>{t('siteV2.port')}</p>
    <div className="settings-actions">
      <button type="button" className="settings-button primary" disabled={busy}
        onClick={() => void run(() => action('site_v2_import',{}))}>{t('siteV2.import')}</button>
      <button className="settings-button" type="button" onClick={() => setOpen(true)}>{t('siteV2.connect')}</button>
      <button type="button" className="settings-button" onClick={() => void run(() => action('site_v2_help',{}))}>{t('siteV2.guide')}</button>
    </div>
    {failed && <p role="alert">{t('siteV2.importError')}</p>}
  </div>;
  return <div className="settings-card wi-import-preview">
    {preview ? <>
      <p><strong>{preview.name}</strong> · {t(preview.canAct ? 'siteV2.canAct' : 'siteV2.readOnly')}</p>
      <p>{endpoint.trim()}</p>
      {preview.status.length > 0 && <ul>{preview.status.map(row => <li key={row.id}>
        {row.name} · {t(previewLabels[row.state])}{row.reason && <> · {row.reason}</>}
      </li>)}</ul>}
      <div className="notchshare-actions">
        <button className="settings-button" type="button" disabled={busy}
          onClick={() => void run(() => action('site_v2_save', {id:preview.id}), close)}>{t('siteV2.save')}</button>
        <button className="settings-button" type="button" disabled={busy} onClick={close}>{t('siteV2.cancel')}</button>
      </div>
    </> : <form className="wi-import-preview" onSubmit={event => {
      event.preventDefault();
      if (busy || !endpoint.trim() || !code.trim()) return;
      void run(() => action<SiteV2Preview>('site_v2_preview', {endpoint:endpoint.trim(),code:code.trim(),canAct}), result => {
        if (!result?.id || !Array.isArray(result.status) || (result.canAct && !canAct)) return false;
        setCode('');
        setPreview(result);
        return true;
      });
    }}>
      <label className="settings-field"><span>{t('siteV2.endpoint')}</span>
        <input className="settings-field-input" type="url" required value={endpoint} autoComplete="off" spellCheck={false}
          disabled={busy} onChange={event => setEndpoint(event.target.value)} />
      </label>
      <label className="settings-field"><span>{t('siteV2.code')}</span>
        <input className="settings-field-input" type="password" required value={code} autoComplete="off"
          disabled={busy} onChange={event => setCode(event.target.value)} />
      </label>
      <label><input type="checkbox" checked={canAct} disabled={busy}
        onChange={event => setCanAct(event.target.checked)} />{t('siteV2.allowActions')}</label>
      <div className="notchshare-actions">
        <button className="settings-button" type="submit" disabled={busy || !endpoint.trim() || !code.trim()}>{t('siteV2.preview')}</button>
        <button className="settings-button" type="button" disabled={busy} onClick={close}>{t('siteV2.cancel')}</button>
      </div>
    </form>}
    {busy && <p role="status">{t('siteV2.working')}</p>}
    {failed && <p role="alert">{t(preview ? 'siteV2.saveFailed' : 'siteV2.previewFailed')}</p>}
  </div>;
}

function TaskControls({ action, sourceId, task }: { action: Action; sourceId: string; task: SiteV2Task }) {
  const { t } = useTranslation();
  const [answer, setAnswer] = useState('');
  const [image, setImage] = useState('');
  const [selection, setSelection] = useState<SiteV2Option>();
  const [submitted, setSubmitted] = useState(false);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const submission = useSiteRequest();
  const imageRequest = useSiteRequest();
  const fields = {sourceId,taskId:task.id,revision:task.revision};
  const captcha = task.kind === 'captcha';
  const busy = submission.busy || imageRequest.busy;
  const isCurrent = () => Date.parse(task.expires_at) > Date.now();
  useEffect(() => {
    if (selection) confirmButton.current?.focus();
  }, [selection]);

  function submit(command: TaskCommand) {
    if (busy || submitted || !isCurrent()) return;
    setAnswer('');
    setSelection(undefined);
    void submission.run(() => action('site_v2_action', {...fields,...command}), () => {
      setImage('');
      setSubmitted(true);
    });
  }

  function loadImage() {
    if (busy || !isCurrent()) return;
    void imageRequest.run(() => action<string>('site_v2_image', fields), result => {
      if (!/^data:image\/(?:png|jpeg);base64,/.test(result)) return false;
      setImage(result);
      return true;
    });
  }

  if (submitted) return <p role="status">{t('siteV2.submitted')}</p>;
  return <div className="wi-import-preview">
    {task.kind === 'approval' ? (
      selection ? <>
        <p role="status">{t('siteV2.confirmOption', {option:selection.label})}</p>
        <div className="notchshare-actions">
          <button className="settings-button" type="button" ref={confirmButton}
            disabled={busy} onClick={() => submit({option:selection.id,confirmed:true})}>{t('siteV2.confirm')}</button>
          <button className="settings-button" type="button" disabled={busy} onClick={() => setSelection(undefined)}>{t('siteV2.cancel')}</button>
        </div>
      </> : <div className="notchshare-actions">
        {task.options?.map(option => <button key={option.id} className="settings-button" type="button" disabled={busy}
          onClick={() => {
            if (option.confirm || option.style === 'danger') setSelection(option);
            else submit({option:option.id});
          }}>{option.label}</button>)}
      </div>
    ) : task.needs_image ? <div className="notchshare-actions">
      <button className="settings-button" type="button" disabled={busy} onClick={() => submit({refresh:true})}>
        {t('siteV2.getImage')}
      </button>
    </div> : <>
      {captcha && <div className="notchshare-actions">
        {!image && <button className="settings-button" type="button" disabled={busy} onClick={loadImage}>{t('siteV2.showImage')}</button>}
        {task.refreshable && <button className="settings-button" type="button" disabled={busy}
          onClick={() => submit({refresh:true})}>{t('siteV2.refreshImage')}</button>}
      </div>}
      {image && <img src={image} alt={t('siteV2.image')} style={{maxWidth:'100%',maxHeight:160,objectFit:'contain',justifySelf:'start'}}
        onError={() => { setImage(''); setAnswer(''); }} />}
      {(!captcha || image) && <form className="wi-import-preview" onSubmit={event => {
        event.preventDefault();
        if (answer.trim()) submit({answer:captcha ? answer.trim() : answer});
      }}>
        <label className="settings-field"><span>{t(captcha ? 'siteV2.captchaAnswer' : 'siteV2.textAnswer')}</span>
          <input className="settings-field-input" value={answer} maxLength={task.input?.max_length} disabled={busy}
            autoComplete="off" autoCapitalize="off" spellCheck={false} onChange={event => setAnswer(event.target.value)} />
        </label>
        <button className="settings-button" type="submit" disabled={busy || !answer.trim()}>{t('siteV2.submit')}</button>
      </form>}
    </>}
    {busy && <p role="status">{t('siteV2.working')}</p>}
    {imageRequest.failed && <p role="alert">{t('siteV2.imageFailed')}</p>}
    {submission.failed && <p role="alert">{t('siteV2.actionFailed')}</p>}
  </div>;
}

function SourceControl({ action, sourceId, noticeId, open, choice }: {action:Action;sourceId:string;noticeId?:string;open?:boolean;choice?:'ack'|'hour'|'tomorrow'|'resume'}) {
  const {t} = useTranslation();
  const {busy,failed,run} = useSiteRequest();
  const command = noticeId ? (open ? 'site_v2_open_notice' : 'site_v2_snooze') : 'site_v2_remove';
  const label = open ? 'siteV2.openAction' : choice ? ('siteV2.'+choice) : noticeId ? 'siteV2.snooze' : 'siteV2.remove';
  const error = open ? 'siteV2.openActionFailed' : noticeId ? 'siteV2.snoozeFailed' : 'siteV2.removeFailed';
  return <>
    <button className="settings-button" type="button" disabled={busy}
      onClick={() => void run(() => action(command, noticeId ? {sourceId,noticeId,...(choice?{choice}:{})} : {sourceId}))}>
      {t(busy ? 'siteV2.working' : label)}
    </button>
    {failed && <p role="alert">{t(error)}</p>}
  </>;
}

function WebsiteSource({ source, action, settings, now }: {source:SiteV2Source;action?:Action;settings:boolean;now:number}) {
  const {t} = useTranslation();
  const online = source.availability === 'online';
  const tasks = online && source.canAct && !settings ? source.tasks : [];
  const receipt = source.receipt;
  return <article className="settings-card wi-site-issue" aria-label={source.name}>
    <div className="wi-site-issue-title"><strong>{source.name}</strong> <span>{t(availabilityLabels[source.availability])}</span></div>
    <p>{t(source.canAct ? 'siteV2.canAct' : 'siteV2.readOnly')}</p>
    {settings && <p>{source.endpoint}</p>}
    {tasks.map(task => {
      const key = JSON.stringify([task.id,task.revision,task.needs_image]);
      const matchingReceipt = receipt?.task_id === task.id && receipt.revision === task.revision ? receipt.state : undefined;
      const result = task.result || matchingReceipt;
      const expires = Date.parse(task.expires_at);
      const status = result ? receiptLabels[result] ?? 'siteV2.receipt.other'
        : task.pending ? 'siteV2.submitted' : expires > now ? undefined : 'siteV2.receipt.expired';
      return <section key={key} className="settings-card wi-site-issue" aria-label={task.title}>
        <h4 className="settings-card-title">{task.title}</h4>
        {task.body && <p>{task.body}</p>}
        {expires > now && !status && !task.needs_image && <p>{t('siteV2.expires', {time:dateText(expires)})}</p>}
        {status && <p role="status">{t(status)}</p>}
        {action && !status && <TaskControls action={action} sourceId={source.id} task={task} />}
      </section>;
    })}
    {!settings && online && source.notices.map(n => {
      const waiting = !!n.mutedUntil && n.mutedUntil > now;
      const controls = action && n.kind==='incident' && <div className="settings-actions">
        {n.action_path && <SourceControl action={action} sourceId={source.id} noticeId={n.id} open/>}
        {n.archived ? <SourceControl action={action} sourceId={source.id} noticeId={n.id} choice="resume"/> :
          (['ack','hour','tomorrow'] as const).map(choice=>
            <SourceControl key={choice} action={action} sourceId={source.id} noticeId={n.id} choice={choice}/>)}
      </div>;
      const body=<>{n.reason && <p>{n.reason}</p>}
        <p>{t('siteV2.observed',{time:dateText(n.at)})}</p>{controls}</>;
      return n.archived ? <details key={n.id}>
        <summary>{n.name} · {waiting?t('siteV2.mutedUntil',{time:dateText(n.mutedUntil!)}):t(n.acknowledged?'siteV2.known':'siteV2.ongoing')}</summary>{body}
      </details> : <div key={n.id}>
        <strong>{n.name} · {t(n.kind==='incident'?'siteV2.incident':'siteV2.recovery')}</strong>{body}
      </div>;
    })}
    {!settings && online && !!source.diagnostics?.length && <details>
      <summary>{t('siteV2.diagnostics')} · {source.diagnostics.length}</summary>
      {source.diagnostics.map(d=><div key={d.id} className="settings-card">
        <strong>{d.name}</strong><p>{d.reason || d.state}</p>
        {d.last_success_at && <p>{t('siteV2.lastSuccess')} · {dateText(Date.parse(d.last_success_at))}</p>}
        {d.next_expected_at && <p>{t('siteV2.nextCheck')} · {dateText(Date.parse(d.next_expected_at))}</p>}
      </div>)}
    </details>}
    {online && !settings && receipt && !tasks.some(task => task.id === receipt.task_id && task.revision === receipt.revision) &&
      <p role="status">{t(receiptLabels[receipt.state] ?? 'siteV2.receipt.other')}</p>}
    {action && settings && <SourceControl action={action} sourceId={source.id} />}
  </article>;
}

/**
 * Show website connection management or live status and tasks on the desktop.
 * @param props - Status from the main process and the desktop page's display mode.
 * @returns The site v2 section.
 */
export default function WebsiteConnections({ view, settings }: { view: SiteV2View; settings: boolean }) {
  const {t} = useTranslation();
  const [clockTick, tick] = useState(0);
  const action = !view.locked && typeof window !== 'undefined' ? window.notchCandidate?.action : undefined;
  const now = Date.now();
  const online = view.sources.filter(source => source.availability === 'online');
  const incidents = online.flatMap(source => source.notices).filter(notice => notice.kind === 'incident'&&!notice.archived).length +
    (view.readOnly?.alerts.filter(notice => notice.kind !== 'recovered').length ?? 0);
  const pending = online.flatMap(source => source.canAct ? source.tasks.filter(task => !task.result &&
    !(source.receipt?.task_id === task.id && source.receipt.revision === task.revision) &&
    Date.parse(task.expires_at) > now) : []).length;
  const nextChange = Math.min(...view.sources.flatMap(source => [
    ...source.notices.map(notice => notice.mutedUntil ?? 0),...source.tasks.map(task => Date.parse(task.expires_at))])
    .filter(time => time > now));
  useEffect(() => {
    if (!Number.isFinite(nextChange)) return;
    const timer = setTimeout(() => tick(n => n + 1), Math.min(2_147_483_647, Math.max(0, nextChange - Date.now())));
    return () => clearTimeout(timer);
  }, [nextChange, clockTick]);

  return <section className="wi-import-preview" aria-label={t('siteV2.title')}>
    <h3 className="settings-card-title">{t('siteV2.title')}</h3>
    {!settings && <p>{t('siteV2.summary', {
      incidents,pending,unconfirmed:view.sources.filter(source => source.availability !== 'online').length +
        (view.readOnly?.unconfirmed ?? 0),
    })}</p>}
    {view.locked && <p role="status">{t('siteV2.locked')}</p>}
    {view.error && <p role="alert">{t('monitor.error.storage')}</p>}
    {settings && action && <ConnectWebsite action={action} />}
    {settings && !view.sources.length && <p>{t('siteV2.empty')}</p>}
    <div className="settings-cards">{view.sources.map(source =>
      <WebsiteSource key={source.id} source={source} action={action} settings={settings} now={now} />)}</div>
  </section>;
}
