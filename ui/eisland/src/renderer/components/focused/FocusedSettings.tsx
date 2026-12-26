/* eIsland · https://github.com/JNTMTMTM/eIsland · GPL-3.0-or-later. */
/** Focused settings with eIsland's native sidebar and page navigation. */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavLayout } from '../states/maxExpand/hooks/useNavLayout';
import { NOTCH_SETTINGS_PAGES, NotchShareSettings, requestNotchSettingsPage } from '../states/maxExpand/components/notchShare/NotchShareSettings';
import { normalizeFocusedPages, PAGE_LAYOUT_KEY, type PageChoice } from './pageLayout';

const sections = ['sharing', 'pages', 'updates'] as const;
const sectionLabels = {
  sharing: 'notchShare.preferences',
  pages: 'focusedLayout.title',
  updates: 'notchShare.updates',
};

function destination() {
  const view = document.documentElement.dataset.notchSettingsView;
  return view === 'pages' || view === 'updates' ? view : 'sharing';
}

function preferencePage() {
  const view = document.documentElement.dataset.notchSettingsView;
  return view === 'modules' ? view : 'sharing';
}
export default function FocusedSettings() {
  const { t } = useTranslation();
  const [section, setSection] = useState(destination);
  const { navLayoutConfig, navLayoutLoaded } = useNavLayout();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const writing = useRef(false);
  const rows = normalizeFocusedPages(navLayoutConfig);
  const visible = rows.filter(row => row.visible).length;
  useEffect(() => {
    const open = () => {
      setSection(destination());
      if(destination()==='sharing')requestNotchSettingsPage(preferencePage());
    };
    const openPreference = (event: Event) => {
      const value = (event as CustomEvent<unknown>).detail;
      if (value === 'updates') setSection('updates');
      else if (NOTCH_SETTINGS_PAGES.some(page => page === value)) setSection('sharing');
    };
    window.addEventListener('notchshare:open-settings', open);
    window.addEventListener('notchshare:settings-page', openPreference);
    return () => {
      window.removeEventListener('notchshare:open-settings', open);
      window.removeEventListener('notchshare:settings-page', openPreference);
    };
  }, []);

  async function save(next: PageChoice[]) {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    setFailed(false);
    try {
      if (!(await window.api.storeWrite(PAGE_LAYOUT_KEY, next))) throw Error('save');
      window.dispatchEvent(new CustomEvent(PAGE_LAYOUT_KEY, { detail: next }));
    } catch { setFailed(true); }
    finally { writing.current = false; setSaving(false); }
  }
  function move(index: number, offset: number) {
    const next = [...rows];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    void save(next);
  }
  const pageLabel = (id: string) => id === 'websiteStatus' ? t('notchSites.title') : t('maxExpand.nav.' + id);
  return <div className="max-expand-settings notchshare-native" data-focused-settings>
    <div className="max-expand-settings-layout">
      <nav className="max-expand-settings-sidebar" aria-label={t('notchShare.preferences')}>
        {sections.map(key => <button key={key} data-focused-section={key}
          className={'max-expand-settings-sidebar-item ' + (section === key ? 'active' : '')}
          aria-current={section === key ? 'page' : undefined} onClick={() => setSection(key)}>
          <span className="sidebar-dot" />{t(sectionLabels[key])}
        </button>)}
      </nav>
      <div className="max-expand-settings-panel">
        {section === 'sharing' ? <NotchShareSettings key="sharing" initialPage={preferencePage()} hideUpdates/>
          : section === 'updates' ? <NotchShareSettings key="updates" fixedPage="updates"/>
          : <section className="max-expand-settings-section">
          <h2 className="max-expand-settings-title">{t('focusedLayout.title')}</h2>
          <p className="max-expand-settings-desc">{t('focusedLayout.hint')}</p>
          {failed && <p role="alert">{t('focusedLayout.failed')}</p>}
          <div className="settings-cards">{navLayoutLoaded && rows.map((row, index) => <div key={row.id} data-page-choice={row.id} className="settings-card notch-page-choice">
            <label><input type="checkbox" checked={row.visible} disabled={saving || (row.visible && visible === 1)}
              onChange={() => void save(rows.map(item => item.id === row.id ? {...item, visible: !item.visible} : item))}/>{pageLabel(row.id)}</label>
            <span><button className="settings-button" aria-label={t('focusedLayout.up', {page:pageLabel(row.id)})} disabled={saving || index === 0} onClick={() => move(index, -1)}>↑</button>
            <button className="settings-button" aria-label={t('focusedLayout.down', {page:pageLabel(row.id)})} disabled={saving || index === rows.length - 1} onClick={() => move(index, 1)}>↓</button></span>
          </div>)}</div>
        </section>}
      </div>
    </div>
  </div>;
}
