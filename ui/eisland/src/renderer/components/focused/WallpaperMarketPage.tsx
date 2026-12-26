import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { BUILTIN_WALLPAPERS } from '../../assets/wallpaper/builtinWallpapers';
import useIslandStore from '../../store/isLandStore';
import { readLocalToken, subscribeUserAccountSessionChanged } from '../../utils/userAccount';
import { ISLAND_BG_MEDIA_STORE_KEY, LOCAL_ISLAND_BG_SYNC_EVENT } from '../config/dynamicIslandStorageKeys';
import { WallpaperMarketSection } from '../states/maxExpand/components/setting/components/pluginMarket/WallpaperMarketSection';

export default function WallpaperMarketPage() {
  const { t } = useTranslation();
  const signedIn = useSyncExternalStore(subscribeUserAccountSessionChanged, () => Boolean(readLocalToken()));
  const [online, setOnline] = useState(false);
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState(BUILTIN_WALLPAPERS[0]);
  const [applying, setApplying] = useState(false);
  const [status, setStatus] = useState<'applied' | 'failed' | null>(null);

  async function applyBackground(source: string, options?: { type?: 'image' | 'video' }) {
    const media = { type: options?.type ?? 'image', source };
    if (!(await window.api.storeWrite(ISLAND_BG_MEDIA_STORE_KEY, media))) throw Error('wallpaper_write_failed');
    window.dispatchEvent(new CustomEvent(LOCAL_ISLAND_BG_SYNC_EVENT, { detail: { media, previewUrl: source } }));
    void window.api.settingsPreview('store:island-bg-media', media).catch(() => {});
  }

  async function applyBuiltin() {
    setApplying(true);
    setStatus(null);
    try {
      await applyBackground(selected.src);
      setStatus('applied');
    } catch {
      setStatus('failed');
    } finally {
      setApplying(false);
    }
  }

  return <div className="max-expand-settings-panel notchshare-native" data-wallpaper-market>
    <section className="max-expand-settings-section">
      <h2 className="max-expand-settings-title">{t('maxExpand.nav.wallpaperMarket')}</h2>
      <div className="settings-plugin-market-top-actions">
        <button type="button" className="settings-button" data-wallpaper-builtin aria-pressed={!online}
          onClick={() => setOnline(false)}>{t('focusedWallpaper.builtin')}</button>
        <button type="button" className="settings-button" data-wallpaper-online aria-pressed={online}
          onClick={() => setOnline(true)}>{t('focusedWallpaper.online')}</button>
        {online && signedIn && <>
          <button type="button" className="settings-button" aria-expanded={searchExpanded}
            onClick={() => setSearchExpanded(open => !open)}>{t('settings.pluginMarket.wallpaper.actions.search')}</button>
          <button type="button" className="settings-button"
            onClick={() => setRefresh(v => v + 1)}>{t('settings.pluginMarket.wallpaper.actions.refresh')}</button>
        </>}
      </div>
      {online ? signedIn ? <WallpaperMarketSection key={refresh} onApplyBackground={applyBackground}
        searchExpanded={searchExpanded} onSearchExpandedChange={setSearchExpanded}/> :
        <div className="settings-cards">
          <p>{t('focusedWallpaper.signInHint')}</p>
          <button type="button" className="settings-button" data-wallpaper-login
            onClick={() => useIslandStore.getState().setLogin()}>{t('focusedWallpaper.signIn')}</button>
        </div> :
        <>
          <div className="wi-wallpaper-gallery">
            {BUILTIN_WALLPAPERS.map(wallpaper => <button key={wallpaper.id} type="button" className="settings-card"
              data-builtin-wallpaper={wallpaper.id} aria-pressed={selected.id === wallpaper.id}
              disabled={applying} onClick={() => { setSelected(wallpaper); setStatus(null); }}>
              <img src={wallpaper.preview} alt="" />
              <span>{wallpaper.name}</span>
            </button>)}
          </div>
          <button type="button" className="settings-button" data-wallpaper-apply disabled={applying}
            onClick={() => void applyBuiltin()}>{t('focusedWallpaper.apply')}</button>
          {status && <p role={status === 'failed' ? 'alert' : 'status'} data-wallpaper-result={status}>
            {t(status === 'failed' ? 'settings.pluginMarket.wallpaper.feedback.applyFailed' :
              'settings.pluginMarket.wallpaper.feedback.applySuccess')}</p>}
        </>}
    </section>
  </div>;
}
