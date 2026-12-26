import React from 'react';
export type IconName='home'|'files'|'devices'|'server'|'settings'|'keyboard'|'remote'|'back'|'plus'|'arrow'|'check'|'clipboard'|'clock';
export function Icon({name}:{name:IconName}){
  const shapes:Record<IconName,React.ReactNode>={
    clock:<><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    home:<><path d="M4 10 12 4l8 6v10h-6v-6h-4v6H4Z"/></>,
    files:<><path d="M4 5h6l2 3h8v12H4Z"/><path d="M12 11v6m-3-3 3 3 3-3"/></>,
    devices:<><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 21h8m-4-5v5"/></>,
    server:<><rect x="4" y="3" width="16" height="8" rx="2"/><rect x="4" y="13" width="16" height="8" rx="2"/><path d="M7 7h.1M7 17h.1m4-10h6m-6 10h6"/></>,
    settings:<><circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/></>,
    keyboard:<><rect x="2" y="5" width="20" height="14" rx="3"/><path d="M6 9h1m4 0h1m4 0h1M6 13h1m4 0h1m4 0h1m-9 3h8"/></>,
    remote:<><rect x="2" y="3" width="15" height="12" rx="2"/><path d="M7 20h7m-4-5v5m6-11h6v11h-6Z"/></>,
    back:<path d="m14 5-7 7 7 7"/>,plus:<path d="M12 4v16M4 12h16"/>,arrow:<path d="m9 5 7 7-7 7"/>,check:<path d="m5 12 5 5L20 7"/>,
    clipboard:<><rect x="4" y="5" width="16" height="16" rx="2"/><rect x="8" y="2" width="8" height="6" rx="2"/><path d="M8 12h8m-8 4h6"/></>,
  };
  return <svg className="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes[name]}</svg>;
}
