'use strict';
const { app, BrowserWindow, ipcMain, screen, session, powerMonitor } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { isRelease } = require('./mode.cjs');

const dir = __dirname;
const page = path.join(dir, 'index.html');
const url = pathToFileURL(page).href;
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
function readAnchor(locationFile) {
  try {
    const p = JSON.parse(fs.readFileSync(locationFile, 'utf8'));
    if (Number.isSafeInteger(p?.id) && [p.center, p.top].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) return p;
    console.warn('studio_position_invalid');
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('studio_position_unavailable');
  }
  return null;
}

// Only the visible portion is a mouse target. Use horizontal strips to form
// both rounded corners, keeping one pixel for the renderer's antialiased edge.
function shape(width, height) {
  const r = Math.min(24, Math.floor(height / 2), Math.floor(width / 2));
  const strips = [];
  if (height > 2 * r) strips.push({ x: 0, y: r, width, height: height - 2 * r });
  for (let row = 0; row < r; row++) {
    const x = Math.floor(r - Math.sqrt(r ** 2 - (r - row - 1) ** 2));
    for (const y of [row, height - row - 1]) strips.push({ x, y, width: width - x * 2, height: 1 });
  }
  return strips;
}

function createWindow({profile,qa=false,live}) {
  const mac = process.platform === 'darwin';
  const ozone = process.platform === 'linux' && app.commandLine.getSwitchValue('ozone-platform');
  const x11 = ozone === 'x11' || (process.platform === 'linux' && ozone !== 'wayland' &&
    !!process.env.DISPLAY && process.env.XDG_SESSION_TYPE !== 'wayland' && !process.env.WAYLAND_DISPLAY);
  const locationFile = path.join(profile,'position.json');
  const ses = live ? session.fromPath(path.join(profile,'linked')) : qa ? session.fromPartition('studio-qa') : session.defaultSession;
  const assets = new Set(['index.html', 'style.css', 'tasks.js', 'locale.js', 'art.js', 'cat.js', 'cat.css', 'live-ui.js', 'clip-view.css', 'clip-view.js', 'studio.js']
    .map(name => pathToFileURL(path.join(dir, name)).href));
  ses.webRequest.onBeforeRequest((details, reply) => reply({ cancel: !assets.has(details.url) }));
  ses.on('will-download', event => event.preventDefault());
  ses.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  ses.setPermissionCheckHandler(() => false);

  // Dock visibility is process-wide. Leave it to the desktop in linked mode.
  if (mac && !live && !qa) app.dock?.hide();
  const win = new BrowserWindow({
    title: 'NotchShare · 灵动岛', show: false, width: 132, height: 12,
    frame: false, transparent: true, hasShadow: false, resizable: false,
    // Keep the 12-DIP strip free of native corner insets and accept the
    // initial drag or text-field click while another app is active.
    ...(mac && { roundedCorners: false, acceptFirstMouse: true, minimizable: false }),
    ...(x11 && { roundedCorners: false }),
    // Windows excludes native tool windows from the taskbar and Alt+Tab.
    ...(process.platform === 'win32' && { type: 'toolbar' }),
    thickFrame: false,
    alwaysOnTop: true, skipTaskbar: true, fullscreenable: false, maximizable: false,
    webPreferences: {
      additionalArguments:live?['--notch-studio-live',...(isRelease()?['--notch-island-release']:[])]:[], session: ses, sandbox: true, nodeIntegration: false, contextIsolation: true,
      disableDialogs: true, devTools: qa, preload: path.join(dir, 'preload.cjs')
    }
  });
  if (mac) {
    win.setVisibleOnAllWorkspaces(true, {visibleOnFullScreen: true, skipTransformProcessType: true});
  } else {
    win.setMenu(null);
    if (x11) {
      win.setVisibleOnAllWorkspaces(true);
      // A window manager can reposition a newly mapped top-level window.
      win.once('show', place);
    }
  }
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', event => event.preventDefault());
  wc.on('render-process-gone', () => {
    console.error('studio_renderer_closed');
    if (!live) app.exit(1);
    else if (!win.isDestroyed()) win.destroy();
  });
  let anchor = readAnchor(locationFile), size, drag, painted = false, shown = false;
  function reveal() {
    if (!qa && !shown && size && painted && !win.isDestroyed()) {
      shown = true;
      win.showInactive();
    }
  }
  win.once('ready-to-show', () => { painted = true; reveal(); });
  const peek = () => { if (!win.isDestroyed()) { if (!qa) win.moveTop(); wc.send('studio:peek'); } };
  if (!live) app.on('second-instance',peek);

  function place() {
    if (drag || !size || win.isDestroyed()) return;
    const pinned = screen.getAllDisplays().find(d => d.id === anchor?.id);
    const area = (pinned || screen.getPrimaryDisplay()).workArea;
    const width = Math.min(size.width, area.width), height = Math.min(size.height, area.height);
    const center = pinned ? anchor.center : 0.5, top = pinned ? anchor.top : 0;
    const x = area.x + clamp(Math.round(center * area.width - width / 2), 0, area.width - width);
    const y = area.y + clamp(Math.round(top * area.height), 0, area.height - height);
    win.setBounds({ x, y, width, height }, false);
    // Limit both paint and input if the window manager imposes a larger
    // minimum size. Browser tabs immediately below the strip stay clickable.
    if (process.platform === 'win32' || x11) win.setShape(shape(width, height));
    reveal();
  }

  function move() {
    const cursor = screen.getCursorScreenPoint();
    const { x, y } = cursor;
    if (drag.lastX === x && drag.lastY === y) return;
    // Match the renderer's click tolerance. A slightly shaky click must not
    // overwrite a saved position with a temporarily clamped expanded one.
    if (!drag.next && Math.hypot(x - drag.lastX, y - drag.lastY) <= 3) return;
    drag.lastX = x;
    drag.lastY = y;
    const { id, workArea: area } = screen.getDisplayNearestPoint(cursor);
    const width = Math.min(drag.size.width, area.width), height = Math.min(drag.size.height, area.height);
    const left = clamp(x - drag.offsetX - area.x, 0, area.width - width);
    const top = clamp(y - drag.offsetY - area.y, 0, area.height - height);
    win.setPosition(area.x + left, area.y + top, false);
    drag.next = { id, center: (left + width / 2) / area.width, top: top < 10 ? 0 : top / area.height };
  }
  function begin() {
    if (drag || !size) return;
    const { x, y } = screen.getCursorScreenPoint();
    const b = win.getBounds();
    drag = {
      size, lastX: x, lastY: y, offsetX: x - b.x, offsetY: y - b.y,
      interval: setInterval(move, 16), timeout: setTimeout(() => end(false), 30000)
    };
  }
  function end(save) {
    if (!drag) return;
    clearInterval(drag.interval);
    clearTimeout(drag.timeout);
    if (save) {
      move();
      if (drag.next) {
        anchor = drag.next;
        try { fs.writeFileSync(locationFile, JSON.stringify(anchor)); }
        catch { console.warn('studio_position_write_failed'); }
      }
    }
    const shouldPlace = !save || drag.next || drag.size !== size;
    drag = null;
    if (shouldPlace) place();
  }
  function reflow() {
    if (drag) end(false);
    else place();
    if (anchor && !screen.getAllDisplays().some(d => d.id === anchor.id)) wc.send('studio:collapse');
  }
  function receive(event, action, width, height) {
    if (event.sender !== wc || event.senderFrame !== wc.mainFrame || wc.getURL() !== url) return;
    if (action === 'resize') {
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
      width = clamp(Math.ceil(width), 64, 900);
      height = clamp(Math.ceil(height), 6, 960);
      if (width === size?.width && height === size?.height) return;
      size = { width, height };
      place();
    } else if (action === 'start') begin();
    else if (action === 'end') end(true);
    else if (action === 'quit' && !live) app.quit();
  }
  const changes = ['display-added', 'display-removed', 'display-metrics-changed'];
  const resume = () => { reflow(); wc.send('studio:resume'); };
  powerMonitor.on('resume', resume);
  for (const name of changes) screen.on(name, reflow);
  ipcMain.on('studio:window', receive);
  win.on('blur', () => end(false));
  win.once('closed', () => {
    powerMonitor.off('resume', resume);
    ipcMain.off('studio:window', receive);
    for (const name of changes) screen.off(name, reflow);
    end(false);
  });
  if (live) live.attach(win,url);
  return {
    win,peek,ready:win.loadFile(page),
    // Do not install an unattended update while the island is in use.
    get busy(){return !win.isDestroyed() && (Boolean(drag) || Boolean(size && size.height>12));},
    close(){ if(!win.isDestroyed()) win.destroy(); }
  };
}


module.exports = {createWindow};
