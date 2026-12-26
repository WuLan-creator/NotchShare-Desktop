/*
 * eIsland - https://github.com/JNTMTMTM/eIsland
 * Copyright (C) 2026-present JNTMTMTM and pyisland.com.
 * Original author: JNTMTMTM https://github.com/JNTMTMTM
 * NotchShare integration. GPL-3.0-or-later; author attributions retained.
 */
/** @file NotchShareControls.tsx @description Native eIsland cards for collaboration preferences. @author 鸡哥 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { CandidateState } from '@notchshare/../sdk/candidate';
import { errorText } from '@notchshare/candidate-text';

/** Use the upstream card structure and theme, with no nested application shell. */
export function NotchCard({ title, hint, children, id }: { title: string; hint?: string; children: ReactNode; id?: string }) {
  return <section className="settings-card" data-notch-card={id}>
    <div className="settings-card-header"><div className="settings-card-title">{title}</div>
      {hint && <div className="settings-card-subtitle">{hint}</div>}</div>{children}
  </section>;
}

/** Render a labelled, keyboard-accessible native preference row. */
export function NotchToggle({ title, checked, disabled, change }: { title: string; checked: boolean; disabled?: boolean; change: (v: boolean) => void }) {
  return <div className="settings-card-inline-row"><label className="settings-card-check"><input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={e => change(e.target.checked)} />{title}</label></div>;
}

type Action = (name: string, fields?: Record<string, unknown>) => Promise<unknown>;
/** Share exactly the same persisted preferences between the app and original Settings. */
export function SharingControls({ state, act }: { state: CandidateState | null; act: Action }) {
  const { t } = useTranslation();
  const keyboard = state?.sharing?.keyboard ?? state?.kvm?.enabled === true;
  const clipboard = state?.sharing?.clipboard ?? state?.clipboard?.enabled === true;
  return <div className="settings-cards" data-notch-view="sharing">
    <NotchCard id="kvm" title={t('notchShare.kvm')} hint={t('notchShare.kvmHint')}>
      <NotchToggle title={t('notchShare.kvm')} checked={keyboard} disabled={!state} change={enabled => { void act('kvm_config', { enabled }); }} />
      <label className="settings-field"><span className="settings-field-label">{t('notchShare.layout')}</span>
        <select className="settings-field-input" value={state?.sharing?.side || state?.kvm?.side || 'right'} disabled={!state} onChange={e => { void act('kvm_layout', { side: e.target.value }); }}>
          <option value="right">{t('notchShare.right')}</option><option value="left">{t('notchShare.left')}</option>
        </select></label>
      <p role="status">{state?.kvm?.active ? t(state.kvm.direction === 'receive' ? 'notchShare.controlled' : 'notchShare.controlling') : state?.kvm?.enabled ? t('notchShare.ready') : t('notchShare.paused')}</p>
      {state?.kvm?.active && <button className="settings-action-btn" onClick={() => { void act('kvm_leave'); }}>{t('notchShare.leave')}</button>}
      {state?.sharing?.reason && !state.kvm?.enabled && <p role="status">{errorText(state.sharing.reason)}</p>}
      {state?.kvm?.error && <p role="alert">{errorText(state.kvm.error)}</p>}
    </NotchCard>
    <NotchCard id="clipboard" title={t('notchShare.clipboard')} hint={t('notchShare.clipboardHint')}>
      <NotchToggle title={t('notchShare.clipboard')} checked={clipboard} disabled={!state} change={enabled => { void act('clipboard_config', { enabled }); }} />
      <p>{t('notchShare.clipboardCounts', { sent: state?.clipboard?.sent || 0, received: state?.clipboard?.received || 0 })}</p>
      {state?.clipboard?.error && <p role="alert">{errorText(state.clipboard.error)}</p>}
    </NotchCard>
  </div>;
}
