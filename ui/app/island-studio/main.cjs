'use strict';
// Separate development entry point. Never import the candidate, core or updater.
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const qa = process.argv.includes('--studio-qa');
// Chromium holds locks until process exit. The QA caller owns this temporary
// folder and disposes of it after the Electron process has terminated.
function qaProfile() {
  try {
    const p = fs.realpathSync(process.env.NOTCH_STUDIO_QA_DIR);
    if (path.dirname(p) === fs.realpathSync(app.getPath('temp')) &&
        /^ns-studio-qa-[a-zA-Z0-9]{6}$/.test(path.basename(p)) && !fs.readdirSync(p).length) return p;
  } catch { /* Fail closed before creating a session. */ }
  console.error('studio_qa_profile_required');
  process.exit(1);
}
const profile = qa ? qaProfile() : path.join(app.getPath('appData'), 'notchshare-island-studio');
fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
app.enableSandbox();
app.commandLine.appendSwitch('disable-background-networking');
app.setName('NotchShare Island Studio');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
if (process.platform === 'win32') app.setAppUserModelId('NotchShare.IslandStudio');

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(()=>require('./window.cjs').createWindow({profile,qa}).ready).catch(error => {
    console.error('studio_launch_failed', error.code || error.name);
    app.exit(1);
  });
}
