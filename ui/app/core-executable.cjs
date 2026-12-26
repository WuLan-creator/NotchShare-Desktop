'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const digest = data => createHash('sha256').update(data).digest('hex');

// Read the OS decision only. Never register a rule or approve a prompt.
function macNetworkAllowed(file, run=require('node:child_process').spawnSync) {
  const query=(...args)=>{
    const check=run('/usr/libexec/ApplicationFirewall/socketfilterfw',args,{
      encoding:'utf8',timeout:2500,env:{...process.env,LANG:'C',LC_ALL:'C'},stdio:['ignore','pipe','ignore'],
    });
    return check.status===0?check.stdout.trim():'';
  };
  const state=query('--getglobalstate');
  if(/\(State = 0\)$/.test(state))return true;
  if(!/\(State = 1\)$/.test(state))return false;
  return query('--getappblocked',file).endsWith(file+' is permitted');
}

// Windows Firewall matches the executable path. Sync the selected release to
// one path without replacing the copy used to roll that release back.
function coreExecutable(release, {platform=process.platform, root=process.env.NOTCH_INSTALL_ROOT,
  override=process.env.NOTCH_CORE_EXECUTABLE, loopback=false,
  upgrading=!!process.env.NOTCH_UPDATE_HEALTH_FILE, allowed=macNetworkAllowed}={}) {
  if (override) return override;
  const source = path.join(release,'target','release',platform==='win32'?'notchd.exe':'notchd');
  const version = path.basename(release);
  if (!['win32','darwin'].includes(platform) || loopback || !root || !/^[1-9]\d*$/.test(version) ||
      path.resolve(release).toLowerCase()!==path.resolve(root,'releases',version).toLowerCase()) return source;

  const runtime = path.join(root,'runtime');
  if (!fs.lstatSync(runtime).isDirectory() || !fs.lstatSync(source).isFile()) throw Error('core_runtime_path');
  const installed = path.join(runtime,platform==='win32'?'notchd.exe':'notchd');
  const old = fs.lstatSync(installed,{throwIfNoEntry:false});
  if (old && !old.isFile()) throw Error('core_runtime_path');
  const binary = fs.readFileSync(source);
  const previous=old?fs.readFileSync(installed):null;
  if (previous?.length===binary.length && digest(previous)===digest(binary)) return installed;

  const staging = path.join(runtime,`.notchd-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(staging,binary,{flag:'wx',mode:0o755});
    fs.renameSync(staging,installed);
    if(platform==='darwin'&&upgrading&&previous){
      let approved=false;
      try{approved=allowed(installed);}catch{/* An unconfirmed background update must not open a listener. */}
      if(!approved){
        fs.writeFileSync(staging,previous,{flag:'wx',mode:0o755});
        fs.renameSync(staging,installed);
        throw Error('core_network_permission');
      }
    }
  } finally {
    fs.rmSync(staging,{force:true});
  }
  return installed;
}

module.exports = { coreExecutable, macNetworkAllowed };
