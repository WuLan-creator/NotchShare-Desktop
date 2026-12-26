'use strict';
const { app, BrowserWindow, ipcMain, screen, globalShortcut } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
app.enableSandbox();
app.setName('NotchShare-M0-Probe');
// M0 uses an isolated userData directory and never reads v2 settings.
app.setPath('userData', path.join(app.getPath('appData'), 'notchshare-v3-m0-probe'));
const test = process.env.NOTCH_TEST_MODE === '1';
const out = process.env.NOTCH_PROBE_OUTPUT;
let win;
let hitArea = null, ignored = true, pointerTimer;
let acceptsInput = null;
function focusPolicy(accept, activate = false) {
  if (acceptsInput === accept && !activate) return;
  if (process.platform === 'linux') {
    const handle = win.getNativeWindowHandle();
    const id = (handle.length >= 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())).toString();
    const args = [path.resolve(__dirname, '../../tools/diagnose/x11_focus.py'), '--window', id, '--pid', String(process.pid), '--input', accept ? 'on' : 'off'];
    if (activate) args.push('--activate');
    execFileSync('python3', args, {timeout: 3000, stdio: 'pipe'});
  } else win.setFocusable(accept);
  acceptsInput = accept;
}
const result = { platform: process.platform, electron: process.versions.electron,
  probe_pid: process.pid, sandbox_requested: true, renderer: null, states: [], samples: [], errors: [] };
function save() { if (out) { fs.mkdirSync(out, { recursive: true }); const temporary = path.join(out, 'ui-probe.tmp'); fs.writeFileSync(temporary, JSON.stringify(result, null, 2)); fs.renameSync(temporary, path.join(out, 'ui-probe.json')); } }
function failure(e) { result.errors.push(String(e.message || e)); console.error(e); save(); }
function resize(state) {
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
  result.display_scale_factor = screen.getPrimaryDisplay().scaleFactor;
  const w = 560, h = 340;
  const offset = test && process.env.NOTCH_PROBE_OFFSET_Y ? Number(process.env.NOTCH_PROBE_OFFSET_Y) : 8;
  if (!Number.isInteger(offset) || offset < 0 || offset + h > height) throw new Error('Probe offset is outside the desktop work area');
  win.setBounds({ x: Math.round(x + (width - w) / 2), y: y + offset, width: w, height: h });
  focusPolicy(state === 'expanded');
  if (state === 'compact' && win.isFocused()) win.blur();
  result.states.push({ state, bounds: win.getBounds(), focused: win.isFocused() });
  save();
}
app.whenReady().then(async () => {
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }
  win = new BrowserWindow({ width: 560, height: 340, frame: false, transparent: true,
    alwaysOnTop: true, skipTaskbar: true, show: false, focusable: process.platform === 'linux', resizable: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('render-process-gone', (_, info) => { failure(`renderer:${info.reason}`); app.exit(1); });
  function valid(e) { return e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame; }
  ipcMain.on('probe:hit-area', (e, area) => {
    if (!valid(e) || !area || !['x','y','width','height','radius'].every(k => Number.isFinite(area[k]))) return;
    if (area.x < 0 || area.y < 0 || area.width < 1 || area.height < 1 || area.x + area.width > 561 || area.y + area.height > 341 || area.radius < 0 || area.radius > 32) return;
    hitArea = area;
  });
  ipcMain.on('probe:state', (e, state) => { if (valid(e) && ['compact', 'expanded'].includes(state)) resize(state); });
  ipcMain.on('probe:metrics', (e, frames) => {
    if (!valid(e) || !Array.isArray(frames) || frames.length !== 240 || !frames.every(n => Number.isFinite(n) && n >= 0)) return;
    const sorted = [...frames].sort((a,b) => a-b);
    result.renderer = { frame_count: frames.length, frame_p95_ms: sorted[Math.ceil(frames.length * .95)-1] };
    save();
  });
  ipcMain.on('probe:close', e => { if (valid(e)) app.quit(); });
  ipcMain.on('probe:animation', (e, data) => {
    if (!valid(e) || !data || typeof data.reduced !== 'boolean' || !Array.isArray(data.frames) || data.frames.length > 300 || !data.frames.every(n => Number.isFinite(n) && n >= 0)) return;
    const frames = [...data.frames].sort((a,b) => a-b);
    (result.animations ||= []).push({ reduced: data.reduced, frame_count: frames.length, p95_ms: frames.length ? frames[Math.ceil(frames.length*.95)-1] : null }); save();
  });
  await win.loadFile(path.resolve(__dirname, '../../out/ui/index.html'));
  resize('compact'); win.setIgnoreMouseEvents(true); win.showInactive();
  const nativeHandle = win.getNativeWindowHandle();
  result.native_window_id = (nativeHandle.length >= 8 ? nativeHandle.readBigUInt64LE() : BigInt(nativeHandle.readUInt32LE())).toString();
  pointerTimer = setInterval(() => {
    if (win.isDestroyed() || !hitArea) return;
    const cursor = screen.getCursorScreenPoint(), bounds = win.getBounds();
    const x = cursor.x - bounds.x - hitArea.x, y = cursor.y - bounds.y - hitArea.y;
    const { width, height } = hitArea, radius = Math.min(hitArea.radius,width/2,height/2);
    const dx = x - Math.max(radius,Math.min(width-radius,x));
    const dy = y - Math.max(radius,Math.min(height-radius,y));
    const hit = x >= 0 && x < width && y >= 0 && y < height && dx*dx + dy*dy <= radius*radius;
    if (ignored === hit) { ignored = !hit; win.setIgnoreMouseEvents(ignored); }
  }, 16);
  if (!globalShortcut.register('CommandOrControl+Alt+Shift+I', () => {
    win.focus(); focusPolicy(true, true); win.webContents.focus(); win.webContents.send('probe:activate');
  })) failure('Probe keyboard shortcut Ctrl+Alt+Shift+I is unavailable');
  if (test) {
    result.gpu_features = app.getGPUFeatureStatus();
    result.reduced_motion_requested = await win.webContents.executeJavaScript('window.matchMedia("(prefers-reduced-motion: reduce)").matches');
    result.sandbox_observed = await win.webContents.executeJavaScript('window.notchProbe.info.sandboxed');
    result.renderer_node_access = await win.webContents.executeJavaScript('typeof require !== "undefined" || typeof process !== "undefined"');
    if (!result.sandbox_observed || result.renderer_node_access) { failure('Renderer sandbox isolation check failed'); app.exit(1); return; }
    const snap = async name => { if (out) fs.writeFileSync(path.join(out, `${name}-renderer.png`), (await win.webContents.capturePage()).toPNG()); };
    save();
    await new Promise(r => setTimeout(r, 600));
    try { await snap('compact'); } catch(e) { failure(e); }
    if (process.env.NOTCH_NATIVE_PROBE !== '1') setTimeout(async () => { try {
      await win.webContents.executeJavaScript('document.querySelector("button.pill").click()');
      await new Promise(r => setTimeout(r, 500)); await snap('expanded'); save();
    } catch(e) { failure(e); } }, 1500);
    setTimeout(async () => { try { await snap('expanded-measured'); } catch(e) { failure(e); } }, 10000);
    const timer = setInterval(() => { result.samples.push(app.getAppMetrics().map(m => ({ type: m.type, cpu_percent: m.cpu.percentCPUUsage, working_set_kib: m.memory.workingSetSize }))); save(); }, 1000);
    setTimeout(() => { clearInterval(timer); save(); app.quit(); }, 25000);
  }
}).catch(e => { failure(e); app.exit(1); });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { clearInterval(pointerTimer); globalShortcut.unregisterAll(); });
