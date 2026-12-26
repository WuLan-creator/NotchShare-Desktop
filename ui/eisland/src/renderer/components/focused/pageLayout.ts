/* eIsland · https://github.com/JNTMTMTM/eIsland · GPL-3.0-or-later. */
/** Pages supported by the focused Windows and UOS shell. */
export const PAGE_LAYOUT_KEY = 'notchshare-page-layout';
export const FOCUSED_PAGES = ['notchShare', 'todo', 'aiChat', 'websiteStatus', 'serverStatus', 'calculator', 'worldClock',
  'toolbox', 'urlFavorites', 'wallpaperMarket'] as const;
export type FocusedPage = typeof FOCUSED_PAGES[number];
export interface PageChoice { id: FocusedPage; visible: boolean }

export function normalizeFocusedPages(raw: unknown): PageChoice[] {
  const choices: PageChoice[] = [];
  const remaining = new Set<FocusedPage>(FOCUSED_PAGES);
  if (Array.isArray(raw)) {
    for (const row of raw) {
      if (row && remaining.delete(row.id)) choices.push({ id: row.id, visible: row.visible === true });
    }
  }
  const insertServer = remaining.delete('serverStatus');
  for (const id of remaining) choices.push({ id, visible: false });
  if (insertServer) {
    const website = choices.findIndex(row=>row.id==='websiteStatus');
    choices.splice(website+1,0,{id:'serverStatus',visible:choices[website].visible});
  }
  if (!choices.some(row => row.visible)) choices.find(row => row.id === 'notchShare')!.visible = true;
  return choices;
}

/** Persist the migration once without overwriting a concurrent page-management edit. */
export async function readFocusedLayout(api:Pick<Window['api'],'storeRead'|'storeCompareAndSwap'>) {
  const read = () => api.storeRead(PAGE_LAYOUT_KEY,true).catch(()=>null);
  const raw = await read();
  const layout = normalizeFocusedPages(raw);
  if (!Array.isArray(raw) || raw.some(row=>row?.id==='serverStatus')) return layout;
  // Retain other rows and their metadata, including unrecognized IDs from newer versions.
  const next = [...raw];
  const website = layout.findIndex(row=>row.id==='websiteStatus');
  for (const row of layout.slice(0,website+1)) {
    if (!next.some(r=>r?.id===row.id)) next.push(row);
  }
  next.splice(next.findIndex(row=>row?.id==='websiteStatus')+1,0,layout[website+1]);
  const outcome = await api.storeCompareAndSwap(PAGE_LAYOUT_KEY,raw,next).catch(()=>'error');
  return outcome==='conflict' ? normalizeFocusedPages(await read()) : layout;
}

export function lastVisiblePage(pages: ReadonlyArray<{id: string; visible: boolean}>): FocusedPage {
  let last: string | null = null;
  try { last = localStorage.getItem('notchshare:last-page'); } catch { /* use the first visible page */ }
  const visible = pages.filter(row => row.visible);
  return (visible.find(row => row.id === last)?.id || visible[0]?.id || 'notchShare') as FocusedPage;
}
