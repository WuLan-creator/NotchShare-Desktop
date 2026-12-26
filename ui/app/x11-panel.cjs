'use strict';

const { execFile, execFileSync } = require('node:child_process');
const { join } = require('node:path');

function configureX11Panel(window) {
  if (process.platform !== 'linux' || !process.env.DISPLAY ||
      process.env.XDG_SESSION_TYPE === 'wayland') return;
  const xid = window.getNativeWindowHandle().readUInt32LE();
  const args = [join(__dirname, 'x11-panel.py'), String(xid)];
  const options = { timeout: 1200 };
  const warn = () => console.warn('[NotchShare] Could not set X11 panel taskbar hints');
  try {
    execFileSync('python3', args, { ...options, stdio: 'ignore' });
  } catch {
    warn();
  }

  let refresh;
  const refreshAfterMap = () => {
    clearTimeout(refresh);
    // KWin may replace the pre-map state while applying the window's initial flags.
    refresh = setTimeout(() => {
      if (window.isDestroyed() || !window.isVisible()) return;
      execFile('python3', args, options, error => {
        if (error && !window.isDestroyed() && window.isVisible()) warn();
      });
    }, 180);
  };
  window.on('show', refreshAfterMap);
  window.on('restore', refreshAfterMap);
  window.on('always-on-top-changed', refreshAfterMap);
  window.once('closed', () => clearTimeout(refresh));
}

module.exports = { configureX11Panel };
