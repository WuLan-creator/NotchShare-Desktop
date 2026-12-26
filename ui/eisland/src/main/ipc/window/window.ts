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
 * @file window.ts
 * @description 窗口控制相关 IPC 处理模块
 * @description 处理窗口尺寸调整、位置调整和鼠标穿透等 IPC 请求
 * @author 鸡哥
 */

import { app, BrowserWindow, ipcMain, screen } from 'electron';
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { broadcastSettingChange } from '../../utils/broadcast';
import { readIslandScaleConfig, writeIslandScaleConfig } from '../../config/islandScaleConfig';
import { normalizeIslandScale } from '../../../shared/islandScale';
import { readMainWindowBounds, setMainWindowBounds } from '../../window/mainWindowBounds';
import { hideIsland } from '../../window/islandVisibility';
import {
  readIslandShapeModeConfig,
  PILL_ISLAND_HEIGHT,
  PILL_EXPANDED_HEIGHT,
  PILL_NOTIFICATION_HEIGHT,
  PILL_LYRICS_HEIGHT,
  PILL_LYRICS_TRANSLATION_HEIGHT,
  PILL_EXPANDED_FULL_HEIGHT,
  PILL_SETTINGS_HEIGHT,
} from '../../config/storeConfig';

interface WindowIpcSizeOptions {
  expandedWidth: number;
  expandedHeight: number;
  notificationWidth: number;
  notificationHeight: number;
  lyricsWidth: number;
  lyricsHeight: number;
  lyricsTranslationHeight: number;
  expandedFullWidth: number;
  expandedFullHeight: number;
  settingsWidth: number;
  settingsHeight: number;
  islandWidth: number;
  islandHeight: number;
}

interface RegisterWindowIpcHandlersOptions {
  getMainWindow: () => BrowserWindow | null;
  getInitialCenterX: () => number;
  setManualVisibility: (visible: boolean) => void;
  getIslandPositionOffset: () => { x: number; y: number };
  getIslandDisplaySelection: () => string;
  sanitizeIslandDisplaySelection: (selection: unknown) => string;
  setIslandDisplaySelection: (selection: string) => void;
  sanitizeIslandPositionOffset: (offset: { x?: number; y?: number }) => { x: number; y: number };
  applyIslandPositionOffset: (offset: { x: number; y: number }) => void;
  writeIslandPositionOffsetConfig: (offset: { x: number; y: number }) => boolean;
  writeIslandDisplaySelectionConfig: (selection: string) => boolean;
  sizes: WindowIpcSizeOptions;
}

/**
 * 注册窗口控制相关 IPC 处理器
 * @description 注册窗口尺寸调整、位置调整和鼠标穿透的 IPC 事件处理器
 * @param options - 配置选项，包含窗口获取和位置管理函数
 */
/** 鼠标穿透锁定状态 */
let mousePassthroughLocked = false;

/**
 * 切换鼠标穿透锁定状态
 * @description 锁定时窗口始终穿透鼠标事件，解锁后恢复正常行为
 * @param getMainWindow - 获取主窗口函数
 */
export function toggleMousePassthroughLock(getMainWindow: () => BrowserWindow | null): void {
  mousePassthroughLocked = !mousePassthroughLocked;
  const win = getMainWindow();
  if (!win || win.isDestroyed()) return;
  if (mousePassthroughLocked) {
    win.setIgnoreMouseEvents(true, { forward: true });
  } else {
    win.setIgnoreMouseEvents(false);
  }
  win.webContents.send('window:passthrough-lock-changed', mousePassthroughLocked);
}

/**
 * 注册窗口控制相关 IPC 处理器
 * @description 注册窗口尺寸调整、位置调整和鼠标穿透的 IPC 事件处理器
 * @param options - 配置选项，包含窗口获取和位置管理函数
 */
export function registerWindowIpcHandlers(options: RegisterWindowIpcHandlersOptions): void {
  interface WindowTransition { win: BrowserWindow; id: number }
  interface PendingWindowResize {
    win: BrowserWindow;
    bounds: Electron.Rectangle;
    transition: WindowTransition | null;
    frame: Electron.Rectangle | null;
    timer: ReturnType<typeof setTimeout>;
    complete: () => void;
  }
  type Dock = { side: 'top' | 'left' | 'right' | 'floating'; x?: number; y?: number };
  const dockFile = process.env.NOTCH_EISLAND === '1' ? join(app.getPath('userData'), 'eIsland_store', 'notch-side-dock.json') : '';
  let dock: Dock = { side: dockFile ? 'top' : 'floating' };
  const snapDistance = 40;
  const topInset = 56;
  try {
    if (dockFile) {
      const saved: Dock = JSON.parse(readFileSync(dockFile, 'utf8'));
      if (['top', 'left', 'right', 'floating'].includes(saved?.side)
        && typeof saved.x === 'number' && Number.isFinite(saved.x)
        && typeof saved.y === 'number' && Number.isFinite(saved.y)) {
        const work = screen.getDisplayNearestPoint({ x: saved.x, y: saved.y }).workArea;
        // Older versions saved interior positions as "top".
        dock = saved.side === 'top' && saved.y > work.y + topInset ? { ...saved, side: 'floating' } : saved;
      }
    }
  } catch { /* first run or unreadable position */ }
  const sideDocked = () => dock.side === 'left' || dock.side === 'right';
  const horizontalInset = (outer: number, inner: number): number =>
    dock.side === 'left' ? 0 : dock.side === 'right' ? outer - inner : Math.round((outer - inner) / 2);
  let dragTarget: Electron.Rectangle | null = null;
  let activeTransition: WindowTransition | null = null;
  let pendingResize: PendingWindowResize | null = null;
  const logicalWindowRegions = new WeakMap<BrowserWindow, Electron.Rectangle>();
  const reminderLipRegions = new WeakMap<BrowserWindow, Electron.Rectangle>();
  let reminderLipVisible = false;
  let islandScale = readIslandScaleConfig();
  let navigationHover: { point: Electron.Point; bounds: Electron.Rectangle } | null = null;
  let lastResize: { bounds: (win: BrowserWindow) => Electron.Rectangle; compact: boolean } | null = null;

  /**
   * 首次 resize 前也按 idle 宽度返回逻辑边界，排除预留的透明区域。
   * @param win - 灵动岛主窗口。
   * @returns 可见区域的屏幕坐标与尺寸。
   */
  const getVisibleBounds = (win: BrowserWindow): Electron.Rectangle => {
    const bounds = readMainWindowBounds(win);
    const region = logicalWindowRegions.get(win);
    if (region) return { ...region, x: bounds.x + region.x, y: bounds.y + region.y };
    const width = Math.round(options.sizes.islandWidth * islandScale / 100);
    return {
      x: Math.round(bounds.x + (bounds.width - width) / 2),
      y: bounds.y,
      width,
      height: Math.round(getHeight(options.sizes.islandHeight, PILL_ISLAND_HEIGHT) * islandScale / 100),
    };
  };

  const withWindow = (fn: (win: BrowserWindow) => void): void => {
    const win = options.getMainWindow();
    if (!win || win.isDestroyed()) return;
    try {
      fn(win);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes('Object has been destroyed')) {
        console.error('[WindowIPC] handler error:', err);
      }
    }
  };

  const applyWindowGeometry = (
    win: BrowserWindow,
    targetBounds: Electron.Rectangle,
    visibleWidth: number,
    visibleHeight: number,
    compact = false,
  ): void => {
    const currentBounds = readMainWindowBounds(win);
    // Moving an HWND before Chromium supplies the next frame moves the OLD
    // strip with it. Keep the native x/width constant across top-edge hover.
    const backingWidth = Math.max(dock.side === 'top' ? Math.round(options.sizes.settingsWidth * islandScale / 100) : currentBounds.width, targetBounds.width, visibleWidth);
    const backingX = targetBounds.x - horizontalInset(backingWidth, targetBounds.width);
    const region = {
      x: horizontalInset(backingWidth, visibleWidth),
      y: 0,
      width: visibleWidth,
      height: visibleHeight,
    };

    // Match the attached button's dimensions in native-additions.css.
    const lipHeight = compact && reminderLipVisible ? Math.round(20 * islandScale / 100) : 0;
    const lipWidth = Math.min(visibleWidth, Math.ceil(58 * islandScale / 100));
    const regions = [region];
    if (lipHeight > 0) {
      const lip = {
        x: region.x + Math.floor((visibleWidth - lipWidth) / 2),
        y: visibleHeight,
        width: lipWidth,
        height: lipHeight,
      };
      regions.push(lip);
      reminderLipRegions.set(win, lip);
    } else {
      reminderLipRegions.delete(win);
    }
    setMainWindowBounds(win, {
      x: backingX,
      y: targetBounds.y,
      width: backingWidth,
      height: visibleHeight + lipHeight,
    });
    win.setShape(regions);
    logicalWindowRegions.set(win, region);
    win.webContents.invalidate();
  };

  const resizeWindow = (getTargetBounds: (win: BrowserWindow) => Electron.Rectangle, delayMs = 0, compact = false): void => {
    lastResize = { bounds: getTargetBounds, compact };
    const getScaledBounds = (win: BrowserWindow): Electron.Rectangle => {
      const target = getTargetBounds(win);
      const width = Math.round(target.width * islandScale / 100);
      if (sideDocked()) {
        const area = screen.getDisplayNearestPoint({ x: dock.x ?? target.x, y: dock.y ?? target.y }).workArea;
        const w = Math.min(area.width, Math.round((compact ? 80 : target.width) * islandScale / 100));
        const h = Math.min(area.height, Math.round((compact ? 260 : target.height) * islandScale / 100));
        const x = dock.side === 'right' ? area.x + area.width - w : area.x;
        const lipRoom = compact && reminderLipVisible ? Math.round(20 * islandScale / 100) : 0;
        return { x, y: Math.max(area.y, Math.min(dock.y ?? area.y, area.y + area.height - h - lipRoom)), width: w, height: h };
      }
      if (dock.side === 'top') {
        // Use the selected screen and keep the thin strip clear of its window controls.
        const selection = options.getIslandDisplaySelection();
        const area = (screen.getAllDisplays().find(display => String(display.id) === selection) ?? screen.getPrimaryDisplay()).workArea;
        const w = Math.min(area.width, compact ? Math.round(150 * islandScale / 100) : width);
        const center = area.x + area.width / 2 + options.getIslandPositionOffset().x;
        // Use the same rounding and edge constraints for both states, even
        // on fractional zoom and when a saved offset is near a screen corner.
        const canvas = Math.max(w, Math.round(options.sizes.settingsWidth * islandScale / 100));
        const start = canvas > area.width ? area.x + Math.round((area.width - canvas)/2)
          : Math.max(area.x, Math.min(Math.round(center - canvas/2), area.x + area.width - canvas));
        const x = start + horizontalInset(canvas,w);
        const h = Math.round((compact ? 4 : target.height) * islandScale / 100);
        return { x, y: area.y, width: w, height: Math.min(area.height, h) };
      }
      return {
        ...target,
        x: Math.round(target.x + (target.width - width) / 2),
        width,
        height: Math.round(target.height * islandScale / 100),
      };
    };
    const safeDelayMs = Number.isFinite(delayMs) ? Math.max(0, delayMs) : 0;
    withWindow((win) => {
      const targetBounds = getScaledBounds(win);
      if (safeDelayMs === 0) activeTransition = null;
      const transition = activeTransition?.win === win ? activeTransition : null;
      // 相同状态的重复请求不重新计时，否则持续到达的通知会无限推迟裁剪收敛。
      if (safeDelayMs > 0 && pendingResize?.win === win
        && pendingResize.transition === transition
        && pendingResize.bounds.x === targetBounds.x && pendingResize.bounds.y === targetBounds.y
        && pendingResize.bounds.width === targetBounds.width && pendingResize.bounds.height === targetBounds.height) return;
      if (pendingResize) {
        clearTimeout(pendingResize.timer);
        pendingResize = null;
      }
      const currentBounds = readMainWindowBounds(win);
      const currentSize = getVisibleBounds(win);
      const currentAnchorX = currentSize.x + horizontalInset(currentSize.width, targetBounds.width);
      const needsProtection = currentSize.width > targetBounds.width || currentSize.height > targetBounds.height
        || currentAnchorX !== targetBounds.x
        || currentBounds.y !== targetBounds.y;

      if (safeDelayMs > 0 && needsProtection) {
        applyWindowGeometry(
          win,
          {
            ...targetBounds,
            x: currentAnchorX,
            y: currentBounds.y,
          },
          Math.max(currentSize.width, targetBounds.width),
          Math.max(currentSize.height, targetBounds.height),
        );
        const request: PendingWindowResize = {
          win,
          transition,
          bounds: targetBounds,
          frame: null,
          // renderer 完成后才收缩；超时仅用于渲染进程退出等无法确认的情况。
          timer: setTimeout(() => request.complete(), transition ? Math.max(5000, Math.min(safeDelayMs * 3, 30000)) : safeDelayMs),
          complete: () => {
            if (pendingResize !== request) return;
            pendingResize = null;
            clearTimeout(request.timer);
            if (activeTransition === transition) activeTransition = null;
            // 延迟收缩只属于发起请求的窗口，不能裁剪已重建的主窗口。
            if (options.getMainWindow() !== win) return;
            withWindow((currentWindow) => {
              const finalBounds = getScaledBounds(currentWindow);
              applyWindowGeometry(currentWindow, finalBounds, finalBounds.width, finalBounds.height, compact);
            });
          },
        };
        pendingResize = request;
        return;
      }
      applyWindowGeometry(win, targetBounds, targetBounds.width, targetBounds.height, compact);
    });
  };

  /** 获取当前窗口水平中心点（pill 模式用当前窗口中心，notch 模式用初始中心） */
  const getEffectiveCenterX = (win: BrowserWindow): number => {
    const shapeMode = readIslandShapeModeConfig();
    if (shapeMode === 'pill' || process.env.NOTCH_EISLAND === '1') {
      const bounds = readMainWindowBounds(win);
      return bounds.x + bounds.width / 2;
    }
    return options.getInitialCenterX();
  };

  /** 获取当前窗口 y 坐标（notch 模式始终贴顶，pill 模式保持当前 y） */
  const getEffectiveY = (win: BrowserWindow): number => {
    const shapeMode = readIslandShapeModeConfig();
    if (shapeMode === 'notch' && process.env.NOTCH_EISLAND !== '1') {
      const selection = options.getIslandDisplaySelection();
      let targetDisplay = screen.getPrimaryDisplay();
      if (selection !== 'primary') {
        const targetId = Number(selection);
        if (Number.isFinite(targetId)) {
          const found = screen.getAllDisplays().find((d) => d.id === targetId);
          if (found) targetDisplay = found;
        }
      }
      return targetDisplay.workArea.y;
    }
    return readMainWindowBounds(win).y;
  };

  /** 根据当前形态模式返回对应高度（pill 模式各状态加高） */
  const getHeight = (notchHeight: number, pillHeight: number): number => {
    return readIslandShapeModeConfig() === 'pill' ? pillHeight : notchHeight;
  };

  ipcMain.on('window:transition:begin', (event, id: number) => {
    if (!Number.isSafeInteger(id) || id < 1) return;
    withWindow((win) => {
      if (event.sender !== win.webContents) return;
      if (activeTransition?.win === win && activeTransition.id === id) return;
      if (pendingResize) {
        clearTimeout(pendingResize.timer);
        pendingResize = null;
      }
      activeTransition = { win, id };
    });
  });

  ipcMain.on('window:transition:complete', (event, id: number) => {
    withWindow((win) => {
      if (event.sender !== win.webContents || activeTransition?.win !== win || activeTransition.id !== id) return;
      const transition = activeTransition;
      activeTransition = null;
      if (pendingResize?.win === win && pendingResize.transition === transition) pendingResize.complete();
    });
  });

  ipcMain.on('window:transition:frame', (event, id: number, rect: Electron.Rectangle) => {
    withWindow((win) => {
      const pending = pendingResize;
      if (event.sender !== win.webContents || !pending?.transition || pending.win !== win
        || pending.transition.id !== id || !rect
        || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return;

      const backing = readMainWindowBounds(win);
      const zoom = islandScale / 100;
      const x = Math.max(0, Math.floor(rect.x * zoom));
      const y = Math.max(0, Math.floor(rect.y * zoom));
      const width = Math.min(backing.width, Math.ceil((rect.x + rect.width) * zoom)) - x;
      const height = Math.min(backing.height, Math.ceil((rect.y + rect.height) * zoom)) - y;
      if (width <= 0 || height <= 0) return;
      const previous = pending.frame;
      if (previous?.x === x && previous.y === y && previous.width === width && previous.height === height) return;

      // Keep the backing canvas for the renderer, but release the transparent area to the app below.
      const frame = { x, y, width, height };
      win.setShape([frame]);
      pending.frame = frame;
    });
  });

  ipcMain.handle('island:scale:get', () => islandScale);

  ipcMain.handle('island:scale:set', (event, value: unknown) => {
    const nextScale = normalizeIslandScale(value);
    if (!writeIslandScaleConfig(nextScale)) return false;
    islandScale = nextScale;
    withWindow((win) => {
      win.webContents.setZoomFactor(islandScale / 100);
    });
    // 重新计算当前目标状态，也取消尚未完成的旧比例延迟收缩。
    resizeWindow(lastResize?.bounds ?? ((win) => ({
      x: Math.round(getEffectiveCenterX(win) - options.sizes.islandWidth / 2),
      y: getEffectiveY(win),
      width: options.sizes.islandWidth,
      height: getHeight(options.sizes.islandHeight, PILL_ISLAND_HEIGHT),
    })), 0, lastResize?.compact ?? true);
    broadcastSettingChange(event.sender.id, 'island:scale', islandScale);
    return true;
  });

  ipcMain.on('window:enable-mouse-passthrough', () => {
    withWindow((win) => {
      win.setIgnoreMouseEvents(true, { forward: true });
    });
  });

  ipcMain.on('window:disable-mouse-passthrough', () => {
    if (mousePassthroughLocked) return;
    withWindow((win) => {
      win.setIgnoreMouseEvents(false);
    });
  });

  ipcMain.on('window:expand', (_event, delayMs = 0) => {
    resizeWindow((win) => {
      const centerX = getEffectiveCenterX(win);
      return {
        x: Math.round(centerX - options.sizes.expandedWidth / 2),
        y: getEffectiveY(win),
        width: options.sizes.expandedWidth,
        height: getHeight(options.sizes.expandedHeight, PILL_EXPANDED_HEIGHT),
      };
    }, delayMs);
  });

  ipcMain.on('window:expand-notification', (_event, delayMs = 0) => {
    resizeWindow((win) => {
      const centerX = getEffectiveCenterX(win);
      return {
        x: Math.round(centerX - options.sizes.notificationWidth / 2),
        y: getEffectiveY(win),
        width: options.sizes.notificationWidth,
        height: getHeight(options.sizes.notificationHeight, PILL_NOTIFICATION_HEIGHT),
      };
    }, delayMs);
  });

  ipcMain.on('window:expand-lyrics', (_event, delayMs = 0) => {
    resizeWindow((win) => {
      const centerX = getEffectiveCenterX(win);
      return {
        x: Math.round(centerX - options.sizes.lyricsWidth / 2),
        y: getEffectiveY(win),
        width: options.sizes.lyricsWidth,
        height: getHeight(options.sizes.lyricsHeight, PILL_LYRICS_HEIGHT),
      };
    }, delayMs);
  });

  ipcMain.on('window:expand-lyrics-translation', (_event, delayMs = 0) => {
    resizeWindow((win) => {
      const centerX = getEffectiveCenterX(win);
      return {
        x: Math.round(centerX - options.sizes.lyricsWidth / 2),
        y: getEffectiveY(win),
        width: options.sizes.lyricsWidth,
        height: getHeight(options.sizes.lyricsTranslationHeight, PILL_LYRICS_TRANSLATION_HEIGHT),
      };
    }, delayMs);
  });

  ipcMain.on('window:expand-full', (_event, delayMs = 0) => {
    resizeWindow((win) => {
      const centerX = getEffectiveCenterX(win);
      return {
        x: Math.round(centerX - options.sizes.expandedFullWidth / 2),
        y: getEffectiveY(win),
        width: options.sizes.expandedFullWidth,
        height: getHeight(options.sizes.expandedFullHeight, PILL_EXPANDED_FULL_HEIGHT),
      };
    }, delayMs);
  });

  ipcMain.on('window:expand-settings', (_event, delayMs = 0, todoPage = false, homePage = false) => {
    const win = options.getMainWindow();
    const previous = process.env.NOTCH_EISLAND === '1' && !todoPage && win ? getVisibleBounds(win) : null;
    resizeWindow((win) => {
      const centerX = getEffectiveCenterX(win);
      return {
        x: Math.round(centerX - options.sizes.settingsWidth / 2),
        y: getEffectiveY(win),
        width: dock.side !== 'top' && options.sizes.settingsWidth===666 ? 640 : options.sizes.settingsWidth,
        height: process.env.NOTCH_EISLAND === '1' && homePage === true ? 306 : process.env.NOTCH_EISLAND === '1' && todoPage === true
          ? getHeight(480, 496)
          : getHeight(options.sizes.settingsHeight, PILL_SETTINGS_HEIGHT),
      };
    }, delayMs);
    if (win && previous && getVisibleBounds(win).height < previous.height) {
      navigationHover = { point: screen.getCursorScreenPoint(), bounds: previous };
    }
  });

  ipcMain.on('window:collapse', (_event, delayMs = 0) => {
    navigationHover = null;
    resizeWindow((win) => {
      const centerX = getEffectiveCenterX(win);
      return {
        x: Math.round(centerX - options.sizes.islandWidth / 2),
        y: getEffectiveY(win),
        width: options.sizes.islandWidth,
        height: getHeight(options.sizes.islandHeight, PILL_ISLAND_HEIGHT),
      };
    }, delayMs, true);
  });

  ipcMain.on('window:hide', () => {
    withWindow((win) => {
      options.setManualVisibility(false);
      hideIsland(win);
    });
  });

  ipcMain.handle('window:get-mouse-position', () => {
    const point = screen.getCursorScreenPoint();
    return { x: point.x, y: point.y };
  });

  // Native gestures update the saved anchor; upstream morph animations only move the window.
  ipcMain.on('window:drag-delta', (event, dx: number, dy: number) => {
    if (process.env.NOTCH_EISLAND !== '1' || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    withWindow((win) => {
      if (event.sender !== win.webContents) return;
      const visible = getVisibleBounds(win);
      const previous = dragTarget ?? visible;
      const next = { ...previous, x: previous.x + dx, y: previous.y + dy };
      const display = screen.getDisplayMatching(next);
      const work = display.workArea;
      const width = Math.min(next.width, work.width), height = Math.min(next.height, work.height);
      const x = Math.max(work.x, Math.min(next.x, work.x + work.width - width));
      const y = Math.max(work.y, Math.min(next.y, work.y + work.height - height));
      // DDE may constrain the transparent backing window at the screen edge.
      // Keep the requested visible position for snapping, rather than its clamp.
      dragTarget = next;
      options.setIslandDisplaySelection(String(display.id));
      const baseY = work.y + (readIslandShapeModeConfig() === 'pill' ? 46 : 0);
      options.applyIslandPositionOffset(options.sanitizeIslandPositionOffset({ x: x + next.width / 2 - (work.x + work.width / 2), y: y - baseY }));
      const backing = readMainWindowBounds(win);
      const region = logicalWindowRegions.get(win);
      setMainWindowBounds(win, { ...backing, x: x - (region?.x ?? visible.x - backing.x), y });
    });
  });

  ipcMain.on('window:move-delta', (event, dx: number, dy: number) => {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    withWindow((win) => {
      if (process.env.NOTCH_EISLAND === '1' && event.sender !== win.webContents) return;
      if (dock.side !== 'floating') return;
      const bounds = readMainWindowBounds(win);
      setMainWindowBounds(win, {
        x: Math.round(bounds.x + dx), y: Math.round(bounds.y + dy),
        width: bounds.width, height: bounds.height,
      });
    });
  });

  ipcMain.handle('window:get-dock', () => dock.side);

  ipcMain.handle('window:drag:complete', (event) => {
    const win = options.getMainWindow();
    if (process.env.NOTCH_EISLAND !== '1' || !win || event.sender !== win.webContents) return false;
    const desired = dragTarget ?? getVisibleBounds(win);
    const { workArea: area } = screen.getDisplayMatching(desired);
    dragTarget = null;
    const x = Math.max(area.x, Math.min(desired.x, area.x + area.width - desired.width));
    const y = Math.max(area.y, Math.min(desired.y, area.y + area.height - desired.height));
    const next: Dock = {
      side: x - area.x <= snapDistance ? 'left'
        : area.x + area.width - (x + desired.width) <= snapDistance ? 'right'
          : y - area.y <= snapDistance ? 'top' : 'floating',
      x, y,
    };
    try {
      mkdirSync(join(app.getPath('userData'),'eIsland_store'),{recursive:true});
      writeFileSync(dockFile+'.tmp',JSON.stringify(next));renameSync(dockFile+'.tmp',dockFile);dock=next;
      if (next.side === 'floating') {
        const bounds = readMainWindowBounds(win);
        setMainWindowBounds(win, { ...bounds, x: x - horizontalInset(bounds.width, desired.width), y });
      }
      broadcastSettingChange(-1,'store:notch-side-dock',dock);
      if (lastResize) resizeWindow(lastResize.bounds, 0, lastResize.compact);
    } catch { return false; }
    const position = options.writeIslandPositionOffsetConfig(options.getIslandPositionOffset());
    const display = options.writeIslandDisplaySelectionConfig(options.getIslandDisplaySelection());
    return position && display;
  });

  ipcMain.on('window:todo-reminder-lip', (event, visible: boolean) => {
    if (process.env.NOTCH_EISLAND !== '1' || typeof visible !== 'boolean' || visible === reminderLipVisible) return;
    withWindow((win) => {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return;
      reminderLipVisible = visible;
      if (lastResize?.compact && !pendingResize && !dragTarget) resizeWindow(lastResize.bounds, 0, true);
    });
  });

  ipcMain.handle('window:get-mouse-window-state', () => {
    const win = options.getMainWindow();
    if (!win || win.isDestroyed()) return null;

    const frame = pendingResize?.win === win ? pendingResize.frame : null;
    let bounds = getVisibleBounds(win);
    if (frame) {
      const backing = readMainWindowBounds(win);
      bounds = { ...frame, x: backing.x + frame.x, y: backing.y + frame.y };
    }
    const point = screen.getCursorScreenPoint();
    const lip = reminderLipRegions.get(win);
    if (lip && point.y >= bounds.y + bounds.height) {
      const backing = readMainWindowBounds(win);
      bounds = { ...lip, x: backing.x + lip.x, y: backing.y + lip.y };
    } else if (!lip && process.platform === 'linux' && process.env.NOTCH_EISLAND === '1'
      && dock.side === 'top' && lastResize?.compact && !pendingResize) {
      // At the default UOS scale the rail is only 3 DIP tall. Extend the
      // polled hover area without adding an invisible native input surface.
      bounds = { ...bounds, height: Math.max(bounds.height, 14) };
    }
    if (navigationHover && (point.x !== navigationHover.point.x || point.y !== navigationHover.point.y)) navigationHover = null;
    return {
      mousePosition: { x: point.x, y: point.y },
      bounds: navigationHover?.bounds ?? bounds,
    };
  });

  ipcMain.handle('window:get-bounds', () => {
    const win = options.getMainWindow();
    if (win && !win.isDestroyed()) {
      return getVisibleBounds(win);
    }
    return null;
  });

  ipcMain.handle('window:island-displays:list', () => {
    const primaryId = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((display) => ({
      id: String(display.id),
      width: display.workArea.width,
      height: display.workArea.height,
      isPrimary: display.id === primaryId,
    }));
  });

  ipcMain.handle('window:island-display:get', () => {
    return options.getIslandDisplaySelection();
  });

  ipcMain.handle('window:island-display:set', (event, selection: unknown) => {
    const nextSelection = options.sanitizeIslandDisplaySelection(selection);
    options.setIslandDisplaySelection(nextSelection);
    const result = options.writeIslandDisplaySelectionConfig(nextSelection);
    broadcastSettingChange(event.sender.id, 'island:display', nextSelection);
    return result;
  });

  ipcMain.handle('window:island-position:get', () => {
    return { ...options.getIslandPositionOffset() };
  });

  ipcMain.handle('window:island-position:set', (event, offset: { x?: number; y?: number }) => {
    const nextOffset = options.sanitizeIslandPositionOffset(offset);
    options.applyIslandPositionOffset(nextOffset);
    const result = options.writeIslandPositionOffsetConfig(nextOffset);
    broadcastSettingChange(event.sender.id, 'island:position', nextOffset);
    return result;
  });
}
