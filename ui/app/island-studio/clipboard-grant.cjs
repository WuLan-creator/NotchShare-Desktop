'use strict'

const fs = require('node:fs')
const path = require('node:path')
const {atomic} = require('../../updater/common.cjs')
const identity = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

// Only the explicit two-device permission can survive the upgrade. The paired
// list, a keyboard layout, an RDP grant or a new device are never substitutes.
// Sharing.update checks both identities against the live, recovered profile
// before configuring the daemon. The old launcher and its executable pins are
// not part of this permission and must not affect the signed release binary.
function readClipboardGrant(profile,platform=process.platform) {
  const file = path.join(profile,'clipboard-group.json')
  try {
    const stat = fs.lstatSync(file,{throwIfNoEntry:false})
    if (!stat || !stat.isFile() || stat.size > 8192) return {}
    const saved = JSON.parse(fs.readFileSync(file,'utf8'))
    if (saved?.version !== 1 || saved.mode === 'revoked' || !Array.isArray(saved.peers)
        || saved.peers.length !== 2 || !saved.peers.every(identity)
        || new Set(saved.peers).size !== 2) return {}
    const group = Object.freeze([...saved.peers])
    const revoke = () => atomic(file,{version:1,mode:'revoked',legacyBridge:false})
    if (platform === 'win32') {
      if (saved.coreMode !== 'runtime' || saved.legacyBridge !== true ||
          !identity(saved.sha256) || !identity(saved.original)) return {}
      return {group,revoke}
    }
    if (['darwin','linux'].includes(platform) && saved.mode === 'adaptive' && group.includes(saved.primary))
      return {group,preferred:saved.primary,revoke}
  } catch {
    // Corrupt or unreadable permission data cannot authorize additional peers.
    console.warn('clipboard_group_unavailable')
  }
  return {}
}

module.exports = {readClipboardGrant}
