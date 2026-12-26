/** Existing eIsland views selected through NotchShare's page management. */
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { PairCodeConfirmation } from './PairCodeConfirmation';
import { MaxExpandContentShell } from '../states/maxExpand/MaxExpandContentShell';
import { TodoDeadlinePicker } from '../states/maxExpand/components/todo/components/TodoDeadlinePicker';
import { useNotchShare, useNotchInputFocus } from '../states/maxExpand/components/notchShare/useNotchShare';
import { copy } from './copy';
import { useTranslation } from 'react-i18next';
import useIslandStore from '../../store/isLandStore';
import './native-additions.css';
import './wisland.css';
import './verification.css';
import { serverSummary } from './serverSummary';
import SshStatus from './SshStatusPage';
import { sshSessionFor } from './sshSetupSession';
const pageLoaders = {
  todo: () => import('../states/maxExpand/components/todo/components/TodoTab').then(m => ({ default: m.TodoTab })),
  notchShare: () => import('../states/maxExpand/components/notchShare/NotchShareTab').then(m => ({ default: m.NotchShareTab })),
  settings: () => import('./FocusedSettings'),
  websiteStatus: () => import('./WebsitePage'),
  calculator: () => import('../states/maxExpand/components/calculator/components/CalculatorTab').then(m => ({ default: m.CalculatorTab })),
  worldClock: () => import('../states/maxExpand/components/worldClock/components/WorldClockTab').then(m => ({ default: m.WorldClockTab })),
  toolbox: () => import('../states/maxExpand/components/toolbox').then(m => ({ default: m.ToolboxTab })),
  urlFavorites: () => import('../states/maxExpand/components/urlFavorites').then(m => ({ default: m.UrlFavoritesTab })),
  wallpaperMarket: () => import('./WallpaperMarketPage'),
  aiChat: () => import('./FocusedAssistant'),
};
const Todo = lazy(pageLoaders.todo);
const Devices = lazy(pageLoaders.notchShare);
const Settings = lazy(pageLoaders.settings);
const Sites = lazy(pageLoaders.websiteStatus);
const Calculator = lazy(pageLoaders.calculator);
const Clock = lazy(pageLoaders.worldClock);
const Toolbox = lazy(pageLoaders.toolbox);
const Favorites = lazy(pageLoaders.urlFavorites);
const WallpaperMarket = lazy(pageLoaders.wallpaperMarket);
const Assistant = lazy(pageLoaders.aiChat);
const percent = (v?:number|null) => typeof v==='number'&&Number.isFinite(v)?Math.round(v)+'%':'—';

export function FocusedContent({state:mode}:{state:string}) {
  const { t: translate } = useTranslation();
  const {state,act,error}=useNotchShare(), inputFocus=useNotchInputFocus();
  const [nextReminderId,setNextReminderId]=useState<number|null>(null);
  const closeReminderPicker=useCallback(()=>setNextReminderId(null),[]);
  const [monitorPage,setMonitorPage]=useState(0);
  useEffect(()=>{if(mode!=='idle')return;const timer=setInterval(()=>setMonitorPage(p=>(p+1)%3),6000);return()=>clearInterval(timer);},[mode]);
  const system=state?.system?.platform==='win32'?state.system:state?.peers.find(p=>p.online&&p.system?.platform==='win32')?.system;
  const live=serverSummary(state);
  const blocks=[
    [copy.windows, `CPU ${percent(system?.cpu_percent)}`,`内存 ${percent(system&&system.memory_used/system.memory_total*100)}`],
    [copy.server,`CPU ${percent(live?.cpu)}`,`内存 ${percent(live?.memory)}`],
    ['服务器磁盘',...([0,1].map(i=>live?.disks[i]?`磁盘${i+1} ${percent(live.disks[i].used)}`:copy.disk+(i+1)+' '+copy.noDisk))],
  ];
  const desktop = state?.desktop;
  const promptIds = new Set(desktop?.prompts);
  const prompts = !state?.verificationOpen && desktop && promptIds.size
    ? desktop.todos.filter(todo => !todo.done && promptIds.has(todo.id))
      .sort((a, b) => (b.dueAt ?? 0) - (a.dueAt ?? 0) || b.createdAt - a.createdAt)
    : [];
  const advance = !state?.verificationOpen && !state?.pairCodeRequest && nextReminderId === null
    ? state?.desktop?.advanceReminders : undefined;
  const selectedPage = useIslandStore(current => current.maxExpandTab);
  const nextPage = advance?.length ? 'todo' : selectedPage;
  useEffect(() => {
    const api = window.notchCandidate?.sshStatus;
    if (!api) return;
    const session = sshSessionFor(api);
    const task = window.requestIdleCallback(() => {
      if (!session.snapshot().loaded) void session.load();
    }, { timeout: 500 });
    return () => window.cancelIdleCallback(task);
  }, []);
  useEffect(() => {
    if (mode !== 'idle' || document.documentElement.dataset.notchLightMotion !== 'true'
        || !Object.hasOwn(pageLoaders, nextPage)) return;
    const task = window.requestIdleCallback(() => {
      const load = pageLoaders[nextPage as keyof typeof pageLoaders];
      if (nextPage === 'aiChat') {
        void pageLoaders.aiChat().then(module => module.preloadFocusedAssistant()).catch(() => {});
      } else {
        void load().catch(() => {});
      }
    }, { timeout: 250 });
    return () => window.cancelIdleCallback(task);
  }, [mode, nextPage]);
  const dock = document.documentElement.dataset.notchDock;
  if(mode==='idle'&&(dock==='left'||dock==='right'))return <div className="idle-content notch-resource-vertical">{[blocks[0],blocks[1],...([0,1].map(i=>['盘'+(i+1),live?.disks[i]?percent(live.disks[i].used):copy.noDisk,'已用容量']))].map((r,i)=><div key={i}><small>{r[0]}</small><span>{r[1]}<br/>{r[2]}</span></div>)}</div>;
  if(mode==='idle')return <div className="idle-content notch-resource-strip" title="Windows、服务器、服务器两块盘；每 6 秒轮换。磁盘数值为已用容量。"><span className="notch-resource-label">{blocks[monitorPage][0]}</span><span>{blocks[monitorPage][1]}</span><span>{blocks[monitorPage][2]}</span></div>;
  return <div className="notch-retained-pages" onFocusCapture={inputFocus} onBlurCapture={()=>requestAnimationFrame(inputFocus)}>
    <PairCodeConfirmation state={state}/>
    {state?.desktop?.error&&<p role="alert">{copy.failed}</p>}
    {!!prompts.length && <div className="notch-todo-reminder settings-card" role="alert">
      <span className="settings-card-label">{translate('notchDeadline.reminder')}</span>
      {prompts.map(todo => <div key={todo.id}>
        <span>{todo.text}</span>
        <div className="notch-reminder-buttons">
          <button className="settings-button" onClick={() => void act('todo_update', {id: todo.id, operation: 'done', done: true})}>{translate('notchDeadline.done')}</button>
          <button className="settings-button" data-reminder-later onClick={() => {
            if (!document.querySelector('[data-deadline-picker]')) setNextReminderId(todo.id);
          }}>{translate('notchDeadline.undone')}</button>
        </div>
      </div>)}
    </div>}
    {nextReminderId !== null && prompts.some(todo => todo.id === nextReminderId) && <TodoDeadlinePicker nextReminder
      cancel={closeReminderPicker} submissionError={error}
      confirm={async nextPrompt => {
        if (await act('todo_update', {id: nextReminderId, operation: 'later', nextPrompt})) closeReminderPicker();
      }}/> }
    <MaxExpandContentShell performanceModeEnabled deferContent={false} renderActiveTab={(tab,fallback)=><Suspense fallback={fallback}>
      {tab==='todo'&&<Todo advanceReminders={advance}/>}{tab==='notchShare'&&<Devices focused/>}{tab==='aiChat'&&<Assistant/>}{tab==='settings'&&<Settings/>}
      {tab==='websiteStatus' && <Sites/>}
      {tab==='serverStatus' && <SshStatus/>}
      {tab==='calculator' && <Calculator/>}{tab==='worldClock' && <Clock/>}
      {tab==='toolbox' && <Toolbox/>}
      {tab==='urlFavorites' && <Favorites/>}
      {tab==='wallpaperMarket' && <WallpaperMarket/>}
    </Suspense>}/>
  </div>;
}
