'use strict';
// Immutable application bootstrap. Installation and updates only move the pointer
// after verifying a signed Intel macOS package and its complete digest.
const { app, dialog }=require('electron');
const fs=require('node:fs'),path=require('node:path');
try {
  if(process.platform!=='darwin'||process.arch!=='x64')throw Error('invalid_target');
  const kit=path.join(__dirname,'distribution');
  const bundled=fs.existsSync(path.join(kit,'public-channel.json'));
  const root=path.join(app.getPath('appData'),bundled?'NotchShare Desktop Runtime':'NotchShare-Desktop');
  if(bundled)require('./install.cjs').provision(root,kit,process.execPath);
  const {version}=JSON.parse(fs.readFileSync(path.join(root,'current.json'),'utf8'));
  if(!Number.isSafeInteger(version)||version<1)throw Error('invalid_version');
  const release=path.join(root,'releases',String(version));
  if(fs.realpathSync(release)!==release)throw Error('invalid_release');
  process.env.NOTCH_INSTALL_ROOT=root;
  process.env.NOTCH_RELEASE_VERSION=String(version);
  require(path.join(release,'ui/app/candidate.cjs'));
} catch {
  dialog.showErrorBox('NotchShare','应用启动失败，请检查当前版本是否完整。你的个人数据已保留。\nNotchShare could not start. Check the installed version. Your data is preserved.');
  app.exit(1);
}
