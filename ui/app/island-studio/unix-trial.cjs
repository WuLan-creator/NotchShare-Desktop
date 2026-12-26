'use strict'
// Separate v102 studio entry. On Unix the installed daemon and native helpers
// remain in place. Route changes are restricted to two locally pinned identities.
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const json=file=>JSON.parse(fs.readFileSync(file,'utf8'))
const id=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)

function readGrant(profile,data){
  const location=path.join(profile,'clipboard-group.json')
  const config=json(location)
  if(config.version!==1)throw Error('studio_clipboard_version')
  if(config.mode==='revoked')return {}
  if(config.mode!=='adaptive'||!Array.isArray(config.peers)||config.peers.length!==2||
    !config.peers.every(id)||new Set(config.peers).size!==2||!config.peers.includes(config.primary))
    throw Error('studio_clipboard_grant')
  const revoke=()=>fs.writeFileSync(location,'{"version":1,"mode":"revoked"}',{mode:0o600})
  const saved=json(path.join(data,'state.json')).peers
  if(config.peers.some(key=>!Object.hasOwn(saved,key))){revoke();return {}}
  return {group:config.peers,preferred:config.primary,revoke}
}

module.exports={readGrant};
