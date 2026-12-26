/* eIsland · GPL-3.0-or-later. */
import {useState,useSyncExternalStore} from 'react';
import {useTranslation} from 'react-i18next';
import {importSessionFor,publicError,type WebsiteFeed} from './websiteImportSession';
import {WEBSITE_DETAIL_FIELDS} from './websiteIssues';

const template={schema:'notchshare.template.v1',title:'Website',reasons:{source_rate_limit:'HTTP 429'},fields:['component','http_status']};
const connection={schema:'notchshare.website.v1',name:'Example',endpoint:'https://example.org/notchshare/v1/',scopes:['status']};
function useImport(){
  const api=typeof window==='undefined'?undefined:window.notchCandidate;
  const session=importSessionFor(api);
  return {session,state:useSyncExternalStore(session.subscribe,session.snapshot,session.snapshot)};
}
export function WebsiteImport(){
  const {t}=useTranslation(),{session,state}=useImport(),p=state.preview;
  const failed=state.feedback&&state.feedback!=='connected'&&state.feedback!=='removed';
  return <section className="wi-website-import" aria-label={t('wiImport.choose')}>
    <button className="settings-button" type="button" data-website-import disabled={!!state.busy||!!p} onClick={()=>session.choose()}>
      {t(state.busy==='choose'?'wiImport.choosing':'wiImport.choose')}</button>
    {p&&<section className="settings-card wi-import-preview" aria-labelledby="wi-import-preview-title" data-website-preview>
      <h3 id="wi-import-preview-title">{t('wiImport.preview')} · {p.name}</h3>
      <p>{t('wiImport.checkEndpoint')}</p><code dir="ltr" data-website-endpoint>{p.endpoint}</code>
      <p>{t('wiImport.readOnly')}</p>
      {p.manual&&<label><input data-website-manual type="checkbox" checked={state.manual} disabled={!!state.busy}
        onChange={e=>session.consent(p.id,e.target.checked)}/>{t('wiImport.manual')}</label>}
      <div className="notchshare-actions"><button type="button" className="settings-button" data-website-connect
        disabled={!!state.busy} onClick={()=>session.connect(p.id)}>{t(state.busy==='connect'?'wiImport.connecting':'wiImport.connect')}</button>
        <button type="button" className="settings-button" data-website-cancel disabled={!!state.busy} onClick={()=>session.cancel(p.id)}>{t('common.cancel')}</button></div>
    </section>}
    {state.feedback&&<p role={failed?'alert':'status'} data-website-feedback={state.feedback}>
      {state.message||t('wiImport.'+state.feedback)}</p>}
  </section>;
}

export function WebsiteFeedManagement({feeds}:{feeds:readonly WebsiteFeed[]}){
  const {t}=useTranslation(),{session,state}=useImport();
  const [confirm,setConfirm]=useState('');
  return <section className="wi-feed-management" aria-label={t('wiImport.saved')}>
    <h3 className="settings-card-title">{t('wiImport.saved')}</h3>
    {!feeds.length&&<p>{t('wiImport.empty')}</p>}
    {feeds.filter(f=>f.id.startsWith('feed-')).map(f=><article className="settings-card" data-website-feed={f.id} key={f.id}>
      <strong>{f.name}</strong><code dir="ltr">{f.endpoint}</code>
      <p>{t(f.manual?(f.manualOnline?'wiImport.manualOnline':'wiImport.manualOffline'):'wiImport.statusOnly')}</p>
      {f.error&&<p role="alert" data-website-feed-error>{publicError(f.error)||t('wiImport.feedFailed')}</p>}
      {confirm===f.id?<div className="notchshare-actions"><button type="button" className="settings-button" data-website-remove-confirm
        disabled={!!state.busy||!!state.preview} onClick={()=>{setConfirm('');return session.remove(f.id);}}>{t('wiImport.confirmRemove')}</button>
        <button type="button" className="settings-button" onClick={()=>setConfirm('')}>{t('common.cancel')}</button></div>:
        <button type="button" className="settings-button" data-website-remove disabled={!!state.busy||!!state.preview}
          onClick={()=>setConfirm(f.id)}>{t('wiImport.remove')}</button>}
    </article>)}
    <details data-website-examples><summary>{t('wiImport.examples')}</summary>
      <p>{t('wiImport.filesHint')}</p>
      <p>{t('wiImport.combined')}</p><pre data-website-example="combined">{JSON.stringify({...connection,template},null,2)}</pre>
      <p>{t('wiImport.separate')}</p><pre data-website-example="connection">{JSON.stringify(connection,null,2)}</pre>
      <pre data-website-example="template">{JSON.stringify(template,null,2)}</pre>
      <p>{t('wiImport.fieldsHint')}</p><code>{WEBSITE_DETAIL_FIELDS.join(', ')}</code><p>{t('wiImport.grantHint')}</p>
    </details>
  </section>;
}
