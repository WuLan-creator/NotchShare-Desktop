import { useEffect, useState } from 'react';
import type { ModelStatus } from '@notchshare/../sdk/candidate';

export function useNotchModels() {
  const api = window.notchCandidate?.models;
  const [status, setStatus] = useState<ModelStatus>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!api) return;
    let active = true;
    let updated = false;
    const off = api.onUpdate(value => {
      updated = true;
      if (active) { setStatus(value); setError(''); }
    });
    void api.status().then(result => {
      if (!active || updated) return;
      if (result.ok) setStatus(result.result);
      else setError(result.error ?? 'model_storage');
    }).catch(() => { if (active && !updated) setError('model_storage'); });
    return () => { active = false; off(); };
  }, [api]);
  return { api, status, error, setStatus };
}
