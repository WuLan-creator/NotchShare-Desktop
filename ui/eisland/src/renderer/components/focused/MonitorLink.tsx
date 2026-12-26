/* eIsland · GPL-3.0-or-later. */
/** Open an explicit destination without changing the user's visible-page preferences. */
import {useTranslation} from 'react-i18next';
import {openSiteSection} from './monitorNavigation';
import {IslandIcon} from './IslandIcon';

export function MonitorLink({home=false, intro=false}:{home?:boolean;intro?:boolean}) {
  const {t}=useTranslation();
  return <>{intro && <p>{t('monitor.inviteHint')}</p>}
    <button type="button" data-open-monitor className={home?'wi-monitor':'settings-button'} onClick={()=>openSiteSection('status')}>{home && <IslandIcon id="websiteStatus"/>}{t(home?'notchSites.title':'monitor.open')}</button>
  </>;
}
