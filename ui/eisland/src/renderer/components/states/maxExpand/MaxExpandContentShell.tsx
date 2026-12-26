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
 * @file MaxExpandContentShell.tsx
 * @description MaxExpand 内容壳组件，承载导航、滚轮切换与通用加载态。
 * @author 鸡哥
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useIslandContentActive } from '../../hooks/islandContentActivity';
import useIslandStore from '../../../store/slices';
import type { MaxExpandTab } from '../../../store/types';
import {
  getStartupMode,
  getStartupModeReady,
  isStartupModeResolved,
  type NavDotId,
} from './config/shellConstants';
import { useNavLayout } from './hooks/useNavLayout';
import { useAppMode } from './hooks/useAppMode';
import { MaxExpandAppNavigation } from './components/app';
import { useTabAnimation } from './hooks/useTabAnimation';
import { useContentReady } from './hooks/useContentReady';
import { shouldIgnoreWheelEvent } from './hooks/useWheelNavigation';
import { getDefaultNavLabel } from './utils/getNavLabel';
import { getAdjacentNavDotId } from './utils/tabNavigation';
import MaxExpandLoading from './maxExpandLoading';
import { WheelIntent } from '../../focused/wheelIntent';
import { IslandIcon } from '../../focused/IslandIcon';
import '../../../styles/settings/settings.css';
import '../../../styles/settings/modules/settings-maxexpand-app-mode.css';

// A single island per renderer. Keep the gesture even across shell remounts.
const islandWheel = new WheelIntent();

export interface MaxExpandContentShellProps {
  renderActiveTab: (activeTab: MaxExpandTab, loadingFallback: React.ReactElement, contentReady: boolean) => React.ReactElement | null;
  deferContent?: boolean;
  performanceModeEnabled?: boolean;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tagName = target.tagName.toLowerCase();
  return target.isContentEditable || tagName === 'input' || tagName === 'textarea' || tagName === 'select';
}

/**
 * 渲染 MaxExpand 通用壳层，负责导航与内容切换控制。
 */
export function MaxExpandContentShell({ renderActiveTab, deferContent = true, performanceModeEnabled = false }: MaxExpandContentShellProps): React.ReactElement {
  const { t } = useTranslation();
  const { setExpanded, maxExpandTab: activeTab, setMaxExpandTab: setActiveTab, maxExpandLauncherVisible, showMaxExpandLauncher } = useIslandStore(useShallow((store) => ({
    setExpanded: store.setExpanded,
    maxExpandTab: store.maxExpandTab,
    setMaxExpandTab: store.setMaxExpandTab,
    maxExpandLauncherVisible: store.maxExpandLauncherVisible,
    showMaxExpandLauncher: store.showMaxExpandLauncher,
  })));
  const contentActive = useIslandContentActive();
  const contentRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const [slideDir, setSlideDir] = useState<'left' | 'right'>('right');
  const [startupMode, setStartupMode] = useState<'integrated' | 'standalone'>(isStartupModeResolved() ? getStartupMode() : 'integrated');
  const { appModeEnabled: configuredAppMode, appModeLoaded } = useAppMode();
  const appModeEnabled = !window.notchCandidate && configuredAppMode;
  const { navLayoutConfig, navLayoutLoaded } = useNavLayout(appModeLoaded && !appModeEnabled);
  const tabAnimation = useTabAnimation();
  const contentReady = useContentReady(deferContent);

  useEffect(() => {
    let cancelled = false;
    getStartupModeReady().then(() => {
      if (!cancelled) setStartupMode(getStartupMode());
    });
    return () => { cancelled = true; };
  }, []);

  const NAV_DOTS: NavDotId[] = useMemo(() => {
    if (window.notchCandidate) return navLayoutConfig.filter(item => item.visible).map(item => item.id as NavDotId);
    if (appModeEnabled) return [];
    const visibleTabs = navLayoutConfig
      .filter((item: { visible: boolean }) => item.visible)
      .map((item: { id: string }) => item.id as NavDotId);
    return startupMode === 'standalone'
      ? ['expanded' as NavDotId, ...visibleTabs]
      : ['expanded' as NavDotId, ...visibleTabs, 'settings' as NavDotId];
  }, [appModeEnabled, navLayoutConfig, startupMode]);
  const navDotsRef = useRef(NAV_DOTS);
  navDotsRef.current = NAV_DOTS;

  useEffect(() => {
    // 导航配置加载前不能判定目标页不可见，否则会覆盖入口指定的标签。
    if (!appModeLoaded || appModeEnabled || !navLayoutLoaded || !contentActive) return;

    // Explicit file, notification and settings routes may open a hidden page temporarily.
    if (window.notchCandidate) return;
    if (startupMode === 'standalone' && navLayoutLoaded && NAV_DOTS.length === 1) {
      setExpanded();
      return;
    }

    const isVisible = NAV_DOTS.includes(activeTab) || (!!window.notchCandidate && activeTab==='settings');
    if (!isVisible && NAV_DOTS.length > 1) {
      setActiveTab(NAV_DOTS[1] as MaxExpandTab);
    }
  }, [NAV_DOTS, activeTab, appModeEnabled, appModeLoaded, navLayoutLoaded, setActiveTab, setExpanded, startupMode, contentActive]);

  const filteredNavDots = useMemo(() => {
    const getNavLabel = (id: NavDotId): string => (window.notchCandidate && id === 'websiteStatus' && t('notchSites.title')) || t(`maxExpand.nav.${id}`, {
      defaultValue: getDefaultNavLabel(id),
    });
    return NAV_DOTS.map((id) => ({ id, label: getNavLabel(id) }));
  }, [t, NAV_DOTS]);
  const filteredNavDotsRef = useRef(filteredNavDots);
  filteredNavDotsRef.current = filteredNavDots;
  const navPagesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const group = navPagesRef.current;
    const selected = group?.querySelector('[aria-current="page"]');
    if (!group || !selected) return;
    const viewport = group.getBoundingClientRect();
    const item = selected.getBoundingClientRect();
    if (item.left < viewport.left) group.scrollLeft += item.left - viewport.left;
    if (item.right > viewport.right) group.scrollLeft += item.right - viewport.right;
  }, [activeTab, filteredNavDots, appModeEnabled]);

  const navigateTab = useCallback((id: NavDotId): void => {
    if (id === 'expanded') { setExpanded(); return; }
    if (window.notchCandidate && navDotsRef.current.includes(id)) {
      try { window.localStorage.setItem('notchshare:last-page', id); } catch { /* retain the current selection in memory */ }
    }
    const dots = navDotsRef.current;
    const curIdx = dots.indexOf(activeTabRef.current);
    const nextIdx = dots.indexOf(id as NavDotId);
    setSlideDir(nextIdx >= curIdx ? 'right' : 'left');
    setActiveTab(id);
  }, [setExpanded, setActiveTab]);

  useEffect(() => {
    const el = contentRef.current;
    if (!el || !contentActive || !appModeLoaded || appModeEnabled || !navLayoutLoaded) return;

    const intent = islandWheel;
    let boundary: HTMLElement | null = null;
    const resetIntent = (): void => { intent.reset(); boundary = null; };
    const handleWheel = (e: WheelEvent): void => {
      const target = e.target instanceof HTMLElement ? e.target : (e.target as Element)?.parentElement;
      if (!target) return;
      if (window.notchCandidate) {
        if (!e.ctrlKey && !e.shiftKey && e.deltaY && intent.consumeTail(performance.now())) {
          e.preventDefault();
          return;
        }
        if (e.defaultPrevented || e.ctrlKey || e.shiftKey || Math.abs(e.deltaX)>Math.abs(e.deltaY) || target.closest('input,textarea,select,[contenteditable=true],[data-deadline-picker],[data-wheel]')) { resetIntent(); return; }
        if (activeTabRef.current === 'settings') return;
        let scroller: HTMLElement | null = null;
        const now = performance.now();
        for (let node: HTMLElement | null = target; node; node = node.parentElement) {
          if (node.scrollHeight > node.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(node).overflowY)) {
            scroller ??= node;
            const inside = e.deltaY > 0 ? node.scrollTop + node.clientHeight < node.scrollHeight - 2 : node.scrollTop > 1;
            if (inside) { boundary = scroller; intent.content(now); return; }
          }
          if (node === el) break;
        }
        if (boundary && scroller && boundary !== scroller && boundary.isConnected) resetIntent();
        boundary = scroller;
        if (!filteredNavDotsRef.current.length) return;
        e.preventDefault();
        const pages = filteredNavDotsRef.current;
        const position = pages.findIndex(dot => dot.id === activeTabRef.current);
        if (position < 0 || !e.deltaY || !pages[position + Math.sign(e.deltaY)]) {
          resetIntent();
          return;
        }
        const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1);
        const absolute = Math.abs(e.deltaY);
        const discrete = e.deltaMode !== 0 || (Number.isInteger(absolute) && (absolute % 100 === 0 || absolute % 120 === 0));
        if (!intent.push(pixels, now, !scroller, discrete)) return;
      } else if (shouldIgnoreWheelEvent(target)) return;
      e.preventDefault();

      const dots = filteredNavDotsRef.current;
      const cur = activeTabRef.current;
      const currentIndex = dots.findIndex(d => d.id === cur);
      if(window.notchCandidate){
        if(currentIndex<0)return;
        const dest=dots[currentIndex+Math.sign(e.deltaY)];
        if(dest && e.deltaY)navigateTab(dest.id);
        return;
      }
      let nextId: NavDotId;
      if (e.deltaY > 0) {
        nextId = dots[(currentIndex + 1) % dots.length].id;
      } else {
        nextId = dots[currentIndex < 0 ? dots.length - 1 : (currentIndex - 1 + dots.length) % dots.length].id;
      }
      navigateTab(nextId);
    };

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab' || e.repeat || e.defaultPrevented || document.querySelector('[data-deadline-picker]')) return;
      if (isEditableTarget(e.target) || (e.target instanceof HTMLElement && e.target.closest('[data-ssh-page]'))) return;

      const tabIds = filteredNavDotsRef.current
        .map((dot) => dot.id)
        .filter((id): id is MaxExpandTab => id !== 'expanded');
      const nextId = getAdjacentNavDotId(tabIds, activeTabRef.current, e.shiftKey ? -1 : 1);
      if (nextId === null) return;

      e.preventDefault();
      navigateTab(nextId);
    };

    window.addEventListener('keydown', handleKeyDown);
    el.addEventListener('wheel', handleWheel, { passive: false });
    el.addEventListener('pointerleave', resetIntent);
    el.addEventListener('pointerdown', resetIntent);
    return () => {
      el.removeEventListener('wheel', handleWheel);
      el.removeEventListener('pointerleave', resetIntent);
      el.removeEventListener('pointerdown', resetIntent);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [navigateTab, contentActive, appModeEnabled, appModeLoaded, navLayoutLoaded]);

  const handleNavClick = (id: NavDotId): void => {
    if (window.notchCandidate && id === 'notchShare') {
      document.documentElement.dataset.notchView = 'home';
      window.dispatchEvent(new CustomEvent('notchshare:route',{detail:{view:'home'}}));
    }
    navigateTab(id);
  };

  const launcherVisible = appModeEnabled && maxExpandLauncherVisible;

  const loadingFallback = (
    <MaxExpandLoading activeTab={activeTab} performanceModeEnabled={performanceModeEnabled} launcherVisible={launcherVisible} />
  );

  let content: React.ReactElement | null = loadingFallback;
  if (appModeLoaded) {
    content = launcherVisible ? null : renderActiveTab(activeTab, loadingFallback, contentReady);
  }

  const pageButtons = !appModeEnabled && filteredNavDots.map(({ id, label }) => (
    <button
      key={id}
      data-page-id={window.notchCandidate ? id : undefined}
      className={`settings-nav-dot ${activeTab === id ? 'active' : ''}`}
      onClick={() => handleNavClick(id)}
      title={label}
      aria-current={activeTab === id ? 'page' : undefined}
      aria-label={t('maxExpand.nav.switchTo', { defaultValue: '切换到{{label}}', label })}
    >{window.notchCandidate && <><IslandIcon id={id}/><span>{t('wi.' + id,{defaultValue:label})}</span></>}</button>
  ));

  return (
    <div className={`settings-content${appModeEnabled ? ' max-expand-app-mode' : ''}${launcherVisible ? ' max-expand-app-mode-launcher' : ''}`} ref={contentRef} data-focused-page={window.notchCandidate?activeTab:undefined}>
      <div className="max-expand-tab-content" onClick={(e) => e.stopPropagation()}>
        {appModeLoaded && appModeEnabled ? (
          <MaxExpandAppNavigation activeTab={activeTab} launcherVisible={launcherVisible}
            animationEnabled={tabAnimation} contentActive={contentActive}
            onSelectApp={setActiveTab} onBackToExpanded={setExpanded} onBackToLauncher={showMaxExpandLauncher}
          >
            {content}
          </MaxExpandAppNavigation>
        ) : (
          <div className={`max-expand-tab-transition${tabAnimation ? ` max-expand-tab-slide-${slideDir}` : ''}`} key={activeTab}>
            {content}
          </div>
        )}
      </div>

      {!appModeEnabled && (
        <div className={window.notchCandidate?'settings-nav-dots wi-nav':'settings-nav-dots'} onClick={(e) => e.stopPropagation()} style={appModeLoaded && navLayoutLoaded ? undefined : { visibility: 'hidden' }}>
          {window.notchCandidate ? <div className="wi-nav-pages" ref={navPagesRef}>{pageButtons}</div> : pageButtons}
          {window.notchCandidate && <button type="button" className="wi-settings" data-notch-settings
            title={t('notchShare.preferences')} aria-label={t('notchShare.preferences')}
            aria-current={activeTab==='settings'?'page':undefined}
            onClick={async()=>{await window.notchCandidate.page('settings');await window.notchCandidate.toggle(true)}}><IslandIcon id="settings"/></button>}
        </div>
      )}
    </div>
  );
}
