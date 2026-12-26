/*
 * eIsland - A sleek, Apple Dynamic Island inspired floating widget for Windows, built with Electron.
 * https://github.com/JNTMTMTM/eIsland
 *
 * Copyright (C) 2026 JNTMTMTM
 * Copyright (C) 2026 pyisland.com
 *
 * Original author: JNTMTMTM[](https://github.com/JNTMTMTM)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 */

/**
 * @file DynamicIslandMain.tsx
 * @description React 19 渲染进程入口，挂载根组件并初始化全局样式
 * @author 鸡哥
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/index.css';
import useIslandStore from '../store/slices';
import { hydrateWeatherLocationConfigFromStore } from '../store/utils/storage';
import { initTheme } from '../utils/theme';
import { initFonts } from '../utils/font';
import { bootstrapAuthSession, refreshAuthSession } from '../utils/authSession';
import i18n from '../i18n';
import DynamicIsland from './DynamicIsland';
import { islandFileDrop } from '@notchshare/island-file-drop';

function applyIslandOpacity(opacity: number): void {
  const safe = Math.max(10, Math.min(100, Math.round(opacity)));
  document.documentElement.style.setProperty('--island-opacity', String(safe));
}

import { installMonitorRoute, openServerStatus, openSiteSection, serverDestination, verificationNavigation } from './focused/monitorNavigation';
import { lastVisiblePage, normalizeFocusedPages, readFocusedLayout, PAGE_LAYOUT_KEY } from './focused/pageLayout';

const root = document.getElementById('root');
if (!root) {
  throw new Error(`[Renderer] ${i18n.t('common.errors.rootMountNotFound', { defaultValue: '未找到 #root 挂载节点' })}`);
}
const rootEl = root;

/** 启动时初始化主题（读取持久化设置并应用 data-theme，在 React 挂载前执行避免闪烁） */
async function bootstrap(): Promise<void> {
  let layout = normalizeFocusedPages(null);
  if (window.notchCandidate) {
    installMonitorRoute(window,useIslandStore.getState);
    layout = await readFocusedLayout(window.api);
    window.api.onSettingsChanged((key, value) => {
      if (key === 'store:' + PAGE_LAYOUT_KEY) layout = normalizeFocusedPages(value);
    });
    useIslandStore.getState().setMaxExpandTab(lastVisiblePage(layout));
  }
  if (window.notchCandidate && navigator.platform.startsWith('Linux')) {
    document.documentElement.dataset.notchLightMotion = 'true';
  }
  if (window.notchCandidate) islandFileDrop.attach(window, window.notchCandidate, () => {
    const store = useIslandStore.getState();
    document.documentElement.dataset.notchView = 'files';
    store.setMaxExpandTab('notchShare'); store.setMaxExpand();
    window.dispatchEvent(new CustomEvent('notchshare:route', { detail: { page: 'files', view: 'files', sending: true } }));
  }, held => { document.documentElement.dataset.notchFileDropHeld = String(held); });
  const verification=verificationNavigation(()=>!!document.querySelector('[data-deadline-picker]'));
  window.notchCandidate?.onUpdate?.(state=>{
    // The first IPC route/hold may arrive before the layout and renderer are ready.
    if(state.verificationOpen&&!verification.active)verification.open();
    if(typeof state.interactionHeld==='boolean')document.documentElement.dataset.notchInteractionHeld=String(state.interactionHeld);
  });
  window.notchCandidate?.onNavigate?.(route=>{
    const store=useIslandStore.getState();
    if(route.verification==='open'){verification.open(route.activate===true);return;}
    if(route.verification==='restore'){verification.finish();return;}
    if(route.close){store.setIdle(true);return;}
    if(route.resume){store.setMaxExpandTab(lastVisiblePage(layout));store.setMaxExpand();return;}
    if(route.page==='home'){
      store.setMaxExpandTab(lastVisiblePage(layout));store.setMaxExpand();
      return;
    }
    if(typeof route.hold==='boolean'){document.documentElement.dataset.notchInteractionHeld=String(route.hold);return;}
    const server=route.page==='server'?serverDestination(route.view):undefined;
    if(route.page==='settings' || server==='modules'){
      document.documentElement.dataset.notchSettingsView = server==='modules' || route.view==='modules'
        ? 'modules' : route.view==='updates' ? 'updates' : route.view==='pages' ? 'pages' : 'sharing';
      store.setMaxExpandTab('settings');store.setMaxExpand();
      window.dispatchEvent(new Event('notchshare:open-settings'));return;
    }
    if(server){
      if(server==='serverStatus')openServerStatus();
      else openSiteSection(server,route.siteIssue);
      return;
    }
    document.documentElement.dataset.notchView=route.view || (route.page==='files'?'files':'devices');
    store.setMaxExpandTab('notchShare');
    store.setMaxExpand();
    window.dispatchEvent(new CustomEvent('notchshare:route',{detail:route}));
  });
  await initTheme();
  await initFonts();
  const token = window.notchCandidate ? null : await bootstrapAuthSession();
  if (!window.notchCandidate) await hydrateWeatherLocationConfigFromStore();

  /** 启动时初始化灵动岛透明度（在 React 挂载前设置，避免首次渲染闪烁） */
  window.api?.islandOpacityGet?.().then((val) => {
    applyIslandOpacity(typeof val === 'number' ? val : 100);
  }).catch(() => {
    applyIslandOpacity(100);
  });

  /** 启动时拉取最新天气数据（内部流程：读缓存 → 获取定位 → 获取天气 → 写缓存） */
  if (!window.notchCandidate) useIslandStore.getState().fetchWeatherData();

  /**
   * 挂载 React 根组件，启动灵动岛 UI
   * @description 使用 StrictMode 捕获潜在问题，生产环境无额外影响
   */
  createRoot(rootEl).render(
    <StrictMode>
      <DynamicIsland />
    </StrictMode>
  );

  // eslint-disable-next-line promise/prefer-await-to-then -- 首屏不等待在线刷新，catch 仅兜底后台任务异常。
  if (!window.notchCandidate) refreshAuthSession(token).catch(console.error);
}

void bootstrap();
