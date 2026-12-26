'use strict';
// The interactive test suites use disposable profiles and private IPC.
// A temporary Cargo executable must never open a network listener on a desktop.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {macNetworkAllowed}=require('../../ui/app/core-executable.cjs');
function installedCore(platform=process.platform,root,allowed=macNetworkAllowed){
  if(!['win32','darwin','linux'].includes(platform))throw Error('unsupported_platform');
  const win=platform==='win32',mac=platform==='darwin';
  const install=root||(win?path.join(process.env.LOCALAPPDATA,'Programs/NotchShare Candidate'):
    path.join(os.homedir(),mac?'Library/Application Support/NotchShare-Desktop':'.local/opt/notchshare-candidate'));
  const name=win?'notchd.exe':'notchd';
  const {version}=JSON.parse(fs.readFileSync(path.join(install,'current.json'),'utf8'));
  if(!Number.isSafeInteger(version)||version<1)throw Error('invalid_installed_version');
  const selected=path.join(install,'releases',String(version),'target/release',name);
  const exe=win||mac?path.join(install,'runtime',name):selected;
  if(!fs.lstatSync(exe).isFile()||!fs.lstatSync(selected).isFile()||
     (exe!==selected&&!fs.readFileSync(exe).equals(fs.readFileSync(selected))))throw Error('runtime_unavailable');
  if(mac&&!allowed(exe))throw Error('core_network_permission');
  return exe;
}
// Older test drivers specify a particular build. Do not silently exercise a
// different version, or fall back to the build directory if it does not match.
function fixtureCore(requested,platform=process.platform,lookup=installedCore){
  if(!['win32','darwin'].includes(platform))return requested;
  const exe=lookup(platform);
  if(!fs.lstatSync(requested).isFile()||!fs.readFileSync(exe).equals(fs.readFileSync(requested))){
    throw Error('desktop_test_build_mismatch');
  }
  return exe;
}
if(require.main===module)process.stdout.write(fixtureCore(process.argv[2]));
module.exports={installedCore,fixtureCore};
