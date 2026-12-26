/*
 * eIsland - https://github.com/JNTMTMTM/eIsland
 * Copyright (C) 2026-present JNTMTMTM and pyisland.com.
 * Original author: JNTMTMTM https://github.com/JNTMTMTM
 * NotchShare integration. GPL-3.0-or-later; author attributions retained.
 */
/** @file useNotchShare.ts @description Live fixed-capability SDK state for native eIsland views. @author 楦″摜 */
import { useEffect, useState } from 'react';
import type { CandidateState, Response } from '@notchshare/../sdk/candidate';
import {websiteInputFocus} from '../../../../focused/websiteImportSession';
import { errorText } from '@notchshare/candidate-text';

/** Subscribe only to the existing authenticated backend; never create a second core. */
export function useNotchShare() {
  const [state, setState] = useState<CandidateState | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let closed = false;
    const off = window.notchCandidate.onUpdate(value => { if (!closed) setState(value); });
    void (async () => {
      const ready = await window.notchCandidate.ready?.();
      if (!ready?.ok || ready.result !== true) throw Error('core_unavailable');
      const r = await window.notchCandidate.action<CandidateState>('status');
      if (!closed) { if (r.ok) setState(r.result); else setError(errorText(r.error)); }
    })().catch(() => { if (!closed) setError(errorText('core_unavailable')); });
    return () => { closed = true; off(); };
  }, []);
  function report<T>(r: Response<T>): T | null {
    setError(r.ok ? '' : errorText(r.error));
    return r.ok ? r.result : null;
  }
  async function act<T = unknown>(name: string, fields: Record<string, unknown> = {}) {
    try { return report(await window.notchCandidate.action<T>(name, fields)); }
    catch { setError(errorText('operation_failed')); return null; }
  }
  return { state, error, act, report };
}

/** Release only this UI input owner on unmount; native dialogs have independent owners. */
export function useNotchInputFocus() {
  useEffect(() => () => { websiteInputFocus(window.notchCandidate,'input',false); }, []);
  return () => {
    const editing = !document.activeElement?.closest('[data-manual-verification]') && !!document.activeElement?.matches('input:not([type=checkbox]), textarea, select, [contenteditable=true]');
    websiteInputFocus(window.notchCandidate,'input',editing);
  };
}
