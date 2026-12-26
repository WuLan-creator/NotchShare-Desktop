import '../states/maxExpand/components/notchShare/notchShare.css';
import { lazy, Suspense, useEffect, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { copy } from './copy';
import { useNotchModels } from '../states/maxExpand/components/notchShare/useNotchModels';
import '../states/maxExpand/components/notchShare/notchModels.css';
const loadChat = () => import('../states/maxExpand/components/agent/components/AiChatTab').then(m => ({ default: m.AiChatTab }));
const loadModels = () => import('../states/maxExpand/components/notchShare/NotchModelSettings').then(m => ({ default: m.NotchModelSettings }));
const Chat = lazy(loadChat);
const Models = lazy(loadModels);
let lastAssistantTab = 'chat';

export function preloadFocusedAssistant() {
  return lastAssistantTab === 'models' ? loadModels() : loadChat();
}

function ChatQuota({compact=false}:{compact?:boolean}={}) {
  const { t } = useTranslation();
  const { api, status } = useNotchModels();
  const [now, setNow] = useState(Date.now);
  const signedIn = status?.selected?.profileId === 'openai-chatgpt-account' && status.account?.state === 'signedIn';
  useEffect(() => {
    if (!signedIn || !api) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
      void api.status().catch(() => {});
    }, 60000);
    return () => window.clearInterval(timer);
  }, [api, signedIn]);
  if(compact&&!signedIn)return null;
  return <div className="notch-chat-quota" aria-label={t('notchModels.quota')} data-model-quota>
    {(['week', 'month'] as const).map(period => {
      const limit = signedIn ? status?.account?.limits[period] : undefined;
      const quota = limit && limit.resetsAt > now ? limit : undefined;
      const label = t('notchModels.quota_' + period);
      const title = quota ? t('notchModels.quotaReset', { date: new Date(quota.resetsAt).toLocaleString() })
        : t('notchModels.quotaUnavailable');
      return <div className="notch-chat-quota-item" key={period} title={title} data-quota-period={period}>
        <div className="notch-chat-quota-ring" data-has-quota={Boolean(quota)}
          style={{ '--quota-fill': (quota?.remaining ?? 0) + '%' } as CSSProperties}
          role={quota ? 'meter' : undefined} aria-label={quota ? label : undefined}
          aria-valuenow={quota?.remaining} aria-valuemin={quota ? 0 : undefined} aria-valuemax={quota ? 100 : undefined}>
          <span>{quota ? quota.remaining + '%' : '—'}</span>
        </div>
        <small>{label}</small>
      </div>;
    })}
  </div>;
}

export default function FocusedAssistant({workspace,configure}:{workspace?:'chat'|'models';configure?:()=>void}={}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState(lastAssistantTab);
  const show = (next: string) => { lastAssistantTab = next; setTab(next); };
  if(workspace)return <div className="workspace-assistant notchshare-native" data-focused-assistant>
    <Suspense fallback={<p>{copy.loading}</p>}>
      {workspace==='chat'?<><ChatQuota compact/><Chat openModelSettings={configure}/></>:<Models/>}
    </Suspense>
  </div>;
  return <div className="max-expand-settings notchshare-native" data-focused-assistant>
    <div className="max-expand-settings-layout">
      <nav className="max-expand-settings-sidebar"><div className="max-expand-settings-sidebar-title">{copy.pages[1]}</div>
        {([['chat',copy.chat],['models',t('notchModels.configure')]]).map(([key,name])=><button key={key} data-assistant-tab={key} className={'max-expand-settings-sidebar-item '+(tab===key?'active':'')} aria-current={tab===key?'page':undefined} onClick={()=>show(key)}><span className="sidebar-dot"/>{name}</button>)}
        {tab==='chat' && <ChatQuota/>}
      </nav>
      <div className="max-expand-settings-panel settings-scrollbar-thin notch-assistant-body"><Suspense fallback={<p>{copy.loading}</p>}>
        {tab==='chat' && <Chat openModelSettings={()=>show('models')}/>}
        {tab==='models' && <Models/>}
      </Suspense></div>
    </div>
  </div>;
}
