'use strict';
if (process.platform === 'linux' && process.env.DISPLAY &&
    (!process.env.GTK_IM_MODULE || !process.env.XMODIFIERS)) {
  // SSH, update relaunches and other non-desktop launchers may lack the IME environment.
  const { spawnSync } = require('node:child_process');
  const desktop = spawnSync('systemctl', ['--user', 'show-environment'],
    { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] });
  if (desktop.status === 0) {
    const inputEnv = {};
    for (const line of desktop.stdout.split('\n')) {
      const setting = /^(GTK_IM_MODULE|XMODIFIERS)=([a-zA-Z0-9_@=,.-]+)$/.exec(line);
      if (setting && !process.env[setting[1]]) inputEnv[setting[1]] = setting[2];
    }
    if (Object.keys(inputEnv).length) {
      // GTK initializes before the Electron entry runs. Keep the updater's PID
      // and health handshake while restarting with the actual session environment.
      process.execve(process.execPath, process.argv, { ...process.env, ...inputEnv });
    }
  }
}
const {app,dialog}=require('electron');
const fs=require('node:fs'),path=require('node:path');
app.enableSandbox();
if(process.env.NOTCH_INSTALL_ROOT && process.env.NOTCH_EISLAND_TEST!=='1') require('./site-invitation.cjs').observe(app,process.argv.slice(1));
const publicBuild=require('./public-channel.cjs').isPublic();
app.setName(publicBuild?'NotchShare':'NotchShare Candidate');app.setAppUserModelId(publicBuild?'NotchShare.Desktop':'NotchShare.Candidate');
const data=process.env.NOTCH_CANDIDATE_DATA||path.join(app.getPath('appData'),publicBuild?'NotchShare Desktop':'notchshare-v3-candidate');
fs.mkdirSync(data,{recursive:true,mode:0o700});app.setPath('userData',data);
process.env.NOTCH_RUNTIME_MODULE=path.join(__dirname,'eisland-runtime.cjs');
process.env.NOTCH_EISLAND='1';
if(process.env.NOTCH_WORKSPACE!=='0'&&(process.env.NOTCH_EISLAND_TEST!=='1'||process.env.NOTCH_WORKSPACE==='1')){
  process.env.NOTCH_WORKSPACE_MODULE=path.join(__dirname,'workspace-window.cjs');
  if(process.platform==='linux'){
    // The software GL process on low-memory UOS machines can keep an entire
    // render cache after the window has gone. Choose CPU compositing at launch.
    const {Preferences}=require('./workspace-settings.cjs');
    if(new Preferences(data).value.workload==='economy')app.disableHardwareAcceleration();
  }
}else delete process.env.NOTCH_WORKSPACE_MODULE;
const store=path.join(data,'eIsland_store');fs.mkdirSync(store,{recursive:true,mode:0o700});
const pageLayoutFile = path.join(store, 'notchshare-page-layout.json');
if (!fs.existsSync(pageLayoutFile)) {
  const upgrading = fs.existsSync(path.join(store, 'first-launch.json'));
  const pages = upgrading ? ['todo', 'aiChat', 'notchShare'] : ['notchShare'];
  try {
    fs.writeFileSync(pageLayoutFile, JSON.stringify(pages.map(id => ({id, visible:true}))), {flag:'wx', mode:0o600});
  } catch (error) { if (error.code !== 'EEXIST') throw error; }
}
// Defaults apply only to the new eIsland settings namespace, never existing identity.
for(const [name,value] of Object.entries({'maxexpand-app-mode-enabled':true,'first-launch':false,'startup-animation-enabled':false})){
 const file=path.join(store,name+'.json');if(!fs.existsSync(file))fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});
}
try{require('../eisland/out/main/index.js');}catch(error){fs.writeFileSync(path.join(data,'eisland-startup-error.log'),new Date().toISOString()+' eisland_startup_failed\n',{mode:0o600});if(process.env.NOTCH_EISLAND_TEST==='1')console.error(error.stack);else dialog.showErrorBox('NotchShare','eIsland 启动失败。原有连接数据已保留。');app.exit(1);}
