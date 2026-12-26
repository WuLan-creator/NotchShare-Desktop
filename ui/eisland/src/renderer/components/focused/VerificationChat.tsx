/* eIsland / https://github.com/JNTMTMTM/eIsland
 * Copyright (C) 2026 NotchShare contributors. GPL-3.0-or-later.
 */
/** @file VerificationChat.tsx
 * @description Read-only Kimi verification conversation in the original chat style.
 * @author 鸡哥
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { VerificationHistory } from '@notchshare/../sdk/candidate';
import { VirtualChatMessages } from '../states/maxExpand/components/agent/components/virtualChatMessages';
import { verificationMessages } from './verificationMessages';

const ignore = () => {};

/** Uses the same message list as ordinary chat; credentials remain in the existing Kimi service. */
export default function VerificationChat() {
  const { t } = useTranslation();
  const [history, setHistory] = useState<VerificationHistory>({version:-1, entries:[]});
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [confirmClear,setConfirmClear] = useState(false);
  const [clearError,setClearError] = useState(false);
  const [clearing,setClearing] = useState(false);
  useEffect(() => {
    let active = true;
    const sdk = window.notchCandidate.verification;
    const read = async () => {
      try {
        const reply = await sdk?.read();
        if (!active) return;
        setError(!reply?.ok);
        if (reply?.ok) setHistory(old => reply.result.version >= old.version ? reply.result : old);
      } catch { if (active) setError(true); }
      finally { if (active) setLoading(false); }
    };
    const off = sdk?.onChange(() => { void read(); });
    void read();
    return () => { active = false; off?.(); };
  }, []);
  const messages = useMemo(() => verificationMessages(history, key => t('notchVerification.'+key)), [history, t]);
  async function clear(){
    if(clearing)return;
    setClearing(true);
    setClearError(false);
    try{const reply=await window.notchCandidate.verification?.clear();setClearError(!reply?.ok);}
    catch{setClearError(true);}
    finally{setConfirmClear(false);setClearing(false);}
  }
  return <div data-verification-chat>
    {error && <p role="alert">{t('notchVerification.loadError')}</p>}
    {clearError && <p role="alert">{t('notchVerification.loadError')}</p>}
    {messages.length ? <>
      <div className="notch-verification-messages">
        <VirtualChatMessages messages={messages} isStreaming={false} agentMode="mihtnelis" r1pxcAvatar={undefined}
      userAvatarUrl={null} showThinking={false} onQuote={ignore} onReportIssue={ignore} navigateToSettingsTab={ignore}
          emptyContent={null}/>
      </div>
      <div className="wi-history-actions">
        {confirmClear ? <>
          <button type="button" disabled={clearing} onClick={()=>void clear()}>{t('notchVerification.clear')}</button>
          <button type="button" disabled={clearing} onClick={()=>setConfirmClear(false)}>{t('common.cancel')}</button>
        </> : <button type="button" onClick={()=>setConfirmClear(true)}>{t('notchVerification.clear')}</button>}
      </div>
    </> : !error&&<p>{t(loading?'notchVerification.loading':'notchVerification.empty')}</p>}
  </div>;
}
