/* eIsland - https://github.com/JNTMTMTM/eIsland
 * Copyright (C) 2026 JNTMTMTM and pyisland.com. GPL-3.0-or-later.
 */
/** @file useSettingsTabState.test.ts @description Navigation survives discarded lazy renders. @author Codex */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSettingsSidebarTabState } from '../useSettingsTabState';
import { SETTINGS_SIDEBAR_DEFAULT_TAB } from '../../config/settingsTabConfig';
import { renderWithHooks, resetLifecycle, runEffects, unmountHooks } from './settingsCoverageHarness';
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  ...(await import('../../../../../../test/elementHarness')).hookMocks,
  ...(await import('./settingsCoverageHarness')).lifecycleHooks
}));
const storage = new Map<string,string>();
let surface: EventTarget;
beforeEach(() => {
  resetLifecycle(); storage.clear(); surface = new EventTarget();
  vi.stubGlobal('window', surface);
  vi.stubGlobal('sessionStorage', {getItem:(key:string)=>storage.get(key)||null,removeItem:(key:string)=>storage.delete(key)});
});
afterEach(() => { unmountHooks(); vi.unstubAllGlobals(); });
it('retains the route during a discarded render and consumes it after commit', () => {
  storage.set('notchshare:settings','1');
  expect(renderWithHooks(useSettingsSidebarTabState)[0]).toBe('notchShare');
  resetLifecycle(); // Lazy child suspended: the first render never committed.
  expect(renderWithHooks(useSettingsSidebarTabState)[0]).toBe('notchShare');
  runEffects();
  expect(storage.has('notchshare:settings')).toBe(false);
  unmountHooks(); resetLifecycle();
  expect(renderWithHooks(useSettingsSidebarTabState)[0]).toBe(SETTINGS_SIDEBAR_DEFAULT_TAB);
});
it('consumes a route received while the settings page is already mounted', () => {
  renderWithHooks(useSettingsSidebarTabState); runEffects();
  storage.set('notchshare:settings','1');
  surface.dispatchEvent(new Event('notchshare:open-settings'));
  expect(renderWithHooks(useSettingsSidebarTabState)[0]).toBe('notchShare');
  expect(storage.has('notchshare:settings')).toBe(false);
});
