'use strict'
// Opt-in for the Windows studio only. Never edit a release, the updater or a firewall rule.
const fs=require('node:fs')
const path=require('node:path')
const crypto=require('node:crypto')

const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex')
const sha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
function bytes(file){
  if(!fs.lstatSync(file).isFile()||!fs.lstatSync(path.dirname(file)).isDirectory())throw Error('studio_runtime_path')
  return fs.readFileSync(file)
}
function replace(file, expected, src, next){
  const body=bytes(src)
  if(digest(body)!==next)throw Error('studio_source_changed')
  const tmp=path.join(path.dirname(file),'.notchd-'+crypto.randomUUID()+'.tmp')
  let owned=false
  try{
    fs.writeFileSync(tmp,body,{flag:'wx',mode:0o755})
    owned=true
    if(digest(bytes(tmp))!==next||digest(bytes(file))!==expected)throw Error('studio_runtime_changed')
    fs.renameSync(tmp,file)
    owned=false
  }finally{
    if(owned)fs.unlinkSync(tmp)
  }
}

function trialCore({profile,root,trial=path.resolve(__dirname,'../../../.local/clipboard-trial/runtime/notchd.exe')}){
  const config=path.join(profile,'clipboard-group.json')
  const official=path.join(root,'releases','102','target','release','notchd.exe')
  const runtime=path.join(root,'runtime','notchd.exe')
  let pin
  try{pin=JSON.parse(bytes(config).toString('utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
  const original=digest(bytes(official))
  const current=digest(bytes(runtime))
  if(!pin || pin.legacyBridge===false){
    if(current!==original)throw Error('studio_runtime_changed')
    return {}
  }
  if(pin.version!==1 || pin.coreMode!=='runtime' || !sha(pin.sha256) || pin.original!==original ||
     pin.legacyBridge!==true || !Array.isArray(pin.peers) || pin.peers.length!==2 ||
     new Set(pin.peers).size!==2 || !pin.peers.every(sha) ||
     (current!==original && current!==pin.sha256))throw Error('studio_release_mismatch')
  let installed=false
  return {
    group:pin.peers,
    // Called only after acquiring the app's single-instance lock.
    activate(){
      if(digest(bytes(trial))!==pin.sha256)throw Error('studio_trial_changed')
      if(current===original)replace(runtime, original, trial, pin.sha256)
      else if(digest(bytes(runtime))!==pin.sha256)throw Error('studio_runtime_changed')
      installed=true
    },
    restore(){
      if(!installed)return
      if(digest(bytes(runtime))!==original)replace(runtime, pin.sha256, official, original)
      installed=false
    },
    revoke(){
      // Invalidate the whole group. Re-pairing a device must not silently restore access.
      fs.writeFileSync(config,JSON.stringify({version:1,legacyBridge:false,peers:[]}),{mode:0o600})
    }
  }
}
module.exports={trialCore}
