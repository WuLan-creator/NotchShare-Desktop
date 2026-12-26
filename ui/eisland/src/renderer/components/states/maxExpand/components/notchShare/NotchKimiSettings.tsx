/** Kimi Code credentials use the native OS-encrypted store, never aiConfig/localStorage. */
import {useEffect, useState, type ReactElement} from 'react';
import {useTranslation} from 'react-i18next';

export function NotchKimiSettings(): ReactElement {
  const {t} = useTranslation();
  const api = window.notchCandidate.kimi!;
  const [key, setKey] = useState('');
  const [region, setRegion] = useState('cn');
  const [model, setModel] = useState('kimi-for-coding');
  const [configured, setConfigured] = useState(false);
  const [secure, setSecure] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const error = (code?: string): string => t(`notchShare.kimi.errors.${code || 'kimi_unavailable'}`, {defaultValue: t('notchShare.kimi.errors.kimi_unavailable')});
  useEffect(() => {
    let active = true;
    void api.status().then(result => {
      if (!active) return;
      if (!result.ok) {setMessage(error(result.error)); return;}
      setRegion(result.result.region); setModel(result.result.model);
      setConfigured(result.result.configured); setSecure(result.result.secure); setLoaded(true);
    }).catch(() => {if (active) setMessage(error());});
    return () => {active = false;};
  }, [api]);
  const run = async (operation: 'save' | 'test' | 'clear'): Promise<void> => {
    if (busy) return; setBusy(true); setMessage('');
    try {
      const result = operation === 'save' ? await api.save({key, region, model}) : operation === 'test' ? await api.test() : await api.clear();
      if (!result.ok) {setMessage(error(result.error)); return;}
      if (operation !== 'test') {
        const status = await api.status();
        if (status.ok) {setConfigured(status.result.configured); setRegion(status.result.region); setModel(status.result.model);}
        setKey('');
      }
      setMessage(t(`notchShare.kimi.${operation}Success`));
    } catch {setMessage(error());} finally {setBusy(false);}
  };
  return <div className="settings-cards" data-notch-kimi-settings>
    <div className="settings-card">
      <div className="settings-card-header">
        <div className="settings-card-title">{t('notchShare.kimi.title')}</div>
        <div className="settings-card-subtitle">{t('notchShare.kimi.hint')}</div>
      </div>
      <div className="settings-field-group">
        <label className="settings-field"><span className="settings-field-label">{t('notchShare.kimi.region')}</span>
          <select className="settings-field-input" value={region} disabled={!loaded || busy} onChange={e => setRegion(e.target.value)}>
            <option value="cn">{t('notchShare.kimi.cn')}</option><option value="global">{t('notchShare.kimi.global')}</option>
          </select>
        </label>
        <label className="settings-field"><span className="settings-field-label">{t('notchShare.kimi.endpoint')}</span>
          <input className="settings-field-input" readOnly value={region === 'cn' ? 'https://api.kimi.com/coding/v1' : 'https://api.kimi.ai/coding/v1'} />
        </label>
        <label className="settings-field"><span className="settings-field-label">{t('notchShare.kimi.key')}</span>
          <input className="settings-field-input" data-notch-kimi-key type="password" autoComplete="off" spellCheck={false}
            value={key} disabled={!loaded || busy || !secure} onChange={e => setKey(e.target.value)}
            placeholder={t(configured ? 'notchShare.kimi.keySaved' : 'notchShare.kimi.keyPlaceholder')} />
        </label>
        <label className="settings-field"><span className="settings-field-label">{t('notchShare.kimi.model')}</span>
          <input className="settings-field-input" value={model} disabled={!loaded || busy} spellCheck={false} onChange={e => setModel(e.target.value)} />
        </label>
        <div className="settings-card-subtitle">{t(!secure && loaded ? 'notchShare.kimi.errors.kimi_key_store' : configured ? 'notchShare.kimi.configured' : 'notchShare.kimi.unconfigured')}</div>
        <div style={{display: 'flex', flexWrap: 'wrap', gap: 8}}>
          <button type="button" className="settings-ai-workspace-add-btn" disabled={!loaded || busy || !secure} onClick={() => void run('save')}>{t('notchShare.kimi.save')}</button>
          <button type="button" className="settings-ai-workspace-add-btn" disabled={!configured || busy || Boolean(key)} onClick={() => void run('test')}>{t('notchShare.kimi.test')}</button>
          <button type="button" className="settings-ai-workspace-add-btn" disabled={!configured || busy} onClick={() => void run('clear')}>{t('notchShare.kimi.clear')}</button>
        </div>
        <div role="status" aria-live="polite">{message}</div>
      </div>
    </div>
  </div>;
}
