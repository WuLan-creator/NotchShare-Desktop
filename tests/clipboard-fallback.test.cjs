'use strict'

// The v102 Unix daemon knows one clipboard peer. No Electron, OS clipboard,
// watcher process, real profile, IPC transport or network is used in these tests.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {readGrant} = require('../ui/app/island-studio/unix-trial.cjs')
const {ClipboardSync} = require('../ui/app/clipboard-sync.cjs')
const {Sharing} = require('../ui/app/sharing.cjs')

const hub = 'a'.repeat(64), mac = 'b'.repeat(64), uos = 'c'.repeat(64), stranger = 'd'.repeat(64)
const config = {version:1, mode:'adaptive', primary:hub, peers:[uos, hub]}
const online = (id, up = true, path = 'direct') => ({id, online:up, path})

function grantFiles(t) {
  const grant = path.join('studio', 'clipboard-group.json')
  const state = path.join('candidate', 'state.json')
  const f = {config, saved:{peers:{[hub]:{}, [uos]:{}, [stranger]:{}}}, writes:0, reads:0}
  t.mock.method(fs, 'readFileSync', (file, encoding) => {
    assert.equal(encoding, 'utf8')
    if (file === grant) return JSON.stringify(f.config)
    assert.equal(file, state)
    f.reads++
    return JSON.stringify(f.saved)
  })
  t.mock.method(fs, 'writeFileSync', (file, value, opts) => {
    assert.equal(file, grant)
    assert.equal(opts.mode, 0o600)
    f.config = JSON.parse(value)
    f.writes++
  })
  f.read = () => readGrant('studio', 'candidate')
  return f
}

test('readGrant accepts only two distinct paired IDs and a primary inside the grant', t => {
  const f = grantFiles(t)
  for (const fields of [
    {version:2}, {mode:'legacy'}, {primary:stranger}, {primary:undefined},
    {peers:null}, {peers:[hub]}, {peers:[hub, uos, stranger]}, {peers:[hub, hub]},
    {peers:[hub, 'x']}, {peers:[hub, uos.toUpperCase()]}
  ]) {
    f.config = {...config, ...fields}
    assert.throws(f.read, fields.version ? /studio_clipboard_version/ : /studio_clipboard_grant/)
  }
  assert.equal(f.reads, 0)
  assert.equal(f.writes, 0)
  f.config = config
  const lease = f.read()
  assert.deepEqual(lease.group, [uos, hub])
  assert.equal(lease.preferred, hub)
  lease.revoke()
  assert.deepEqual(f.config, {version:1, mode:'revoked'})
  assert.deepEqual(f.read(), {})
  assert.equal(f.reads, 1)
})

test('losing either paired identity revokes the grant permanently, even after re-pairing', t => {
  const f = grantFiles(t)
  for (const id of config.peers) {
    f.config = config
    delete f.saved.peers[id]
    assert.deepEqual(f.read(), {})
    assert.deepEqual(f.config, {version:1, mode:'revoked'})
    f.saved.peers[id] = {}
    assert.deepEqual(f.read(), {})
  }
  assert.equal(f.writes, 2)
})

function endpoint(t, local = mac) {
  const other = local === mac ? uos : mac
  const f = {other, configs:[], watches:0, stops:0, revoked:0, peeks:0, saved:[], writes:0, acks:[]}
  const core = {desktopWake:true, async call(action, args) {
    switch (action) {
      case 'clip_config':
        f.configs.push(args)
        if (args.enabled) {
          assert.deepEqual(Object.keys(args).sort(), ['enabled','peer'])
          await f.onConfig?.(args.peer)
        }
        return {enabled:args.enabled}
      case 'clip_peek': f.peeks++; return {item:f.item}
      case 'clip_read': return {data:[65]}
      case 'clip_ack': f.acks.push(args); f.item = null; return {}
      default: throw Error('unexpected_fake_ipc')
    }
  }}
  const clip = f.clip = new ClipboardSync({
    core, ownership:() => false, group:[other,hub], preferred:hub, revokeGroup:() => f.revoked++,
    history:{add:async ({source,id}) => f.saved.push({source,id})},
    clipboard:{writeText:async () => { f.writes++ }},
    watcher:() => { f.watches++; return {ready:Promise.resolve(), stop:() => f.stops++} }
  })
  const settings = {peer:hub, clipboard:true, keyboard:false}
  const read = t.mock.method(fs, 'readFileSync', () => JSON.stringify(settings))
  const share = f.share = new Sharing({core, clip, file:'memory', kvm:{state:{}},
    platform:local === mac ? 'darwin' : 'linux'})
  read.mock.restore()
  share.save = () => { share.state = {...share.state, ...share.settings} }
  f.update = (...peers) => share.update({id:local, peers})
  f.enabled = () => f.configs.filter(c => c.enabled).map(c => c.peer)
  t.after(() => { share.close(); clip.close() })
  return f
}

test('route prefers Windows regardless of direct or relay; an unrelated peer never becomes fallback', t => {
  const {clip} = endpoint(t)
  assert.equal(clip.route(uos, [online(uos), online(hub, true, 'relay')]), hub)
  assert.equal(clip.route(hub, [online(uos, true, 'relay'), online(hub, false)]), uos)
  assert.equal(clip.route(hub, [online(uos, false), online(hub, false), online(stranger)]), hub)
  assert.equal(clip.route(stranger, [online(hub), online(uos)]), stranger)
  assert.equal(new ClipboardSync({}).route(uos, [online(hub)]), uos)
})

test('Mac and UOS both leave and rejoin the Windows hub without restarting watchers or changing preferences', async t => {
  const ends = [endpoint(t, mac), endpoint(t, uos)]
  for (const f of ends) {
    const {other,clip} = f
    await f.update(online(hub), online(other))
    assert.equal(clip.state.enabled, true)
    assert.equal(clip.state.group, true)
    assert.equal(clip.state.legacyBridge, false)
    await f.update(online(other), online(hub, true, 'relay'))
    assert.deepEqual(f.enabled(), [hub])
    await f.update(online(hub, false), online(other), online(stranger))
    assert.equal(clip.state.peer, other)
    await f.update(online(other, true, 'relay'), online(hub, false))
    await f.update(online(hub), online(other))
    assert.deepEqual(f.enabled(), [hub, other, hub])
    assert.equal(f.share.settings.peer, hub)
    assert.equal(f.watches, 1)
    assert.equal(f.stops, 0)
    assert.equal(f.revoked, 0)
  }
})

test('switchPeer respects busy states, grant boundaries and retries a rejected change on a later update', async t => {
  const f = endpoint(t)
  await f.clip.switchPeer(uos)
  assert.equal(f.configs.length, 0)
  await f.update(online(hub), online(uos))
  for (const flag of ['sending','receiving','applying','capturing','configuring']) {
    f.clip[flag] = true
    await f.clip.switchPeer(uos)
    f.clip[flag] = false
  }
  await f.clip.switchPeer(stranger)
  await f.clip.switchPeer(hub)
  assert.deepEqual(f.enabled(), [hub])
  f.onConfig = () => { throw Error('clipboard_busy') }
  await f.update(online(hub, false), online(uos))
  assert.equal(f.clip.state.peer, hub)
  assert.equal(f.clip.state.error, 'clipboard_busy')
  assert.ok(!f.clip.switching)
  delete f.onConfig
  await f.update(online(hub, false), online(uos))
  assert.equal(f.clip.state.peer, uos)
  assert.equal(f.clip.state.error, '')
})

test('defer wake while switching and invalidate late completion when sharing is paused', async t => {
  const f = endpoint(t)
  await f.update(online(hub), online(uos))
  let resolve
  f.onConfig = () => new Promise(done => { resolve = done })
  const pending = f.clip.switchPeer(uos)
  f.clip.wake()
  assert.equal(f.peeks, 0)
  resolve()
  await pending
  assert.equal(f.peeks, 1)
  await new Promise(done => setImmediate(done))
  const back = f.clip.switchPeer(hub)
  assert.ok(f.clip.switching)
  const pause = f.share.set('clipboard', false)
  resolve()
  await Promise.all([back, pause])
  await f.update(online(hub), online(uos))
  assert.equal(f.clip.state.enabled, false)
  assert.deepEqual(f.clip.state.peers, [])
  assert.deepEqual(f.configs.at(-1), {enabled:false})
})

test('the active v102 route alone can apply or save incoming items and never requests forwarding', async t => {
  const f = endpoint(t)
  await f.update(online(hub, false), online(uos))
  for (const origin of [hub, stranger, uos]) {
    f.item = {id:'event', origin, size:1, mime:'text/plain'}
    await f.clip.receive()
  }
  assert.equal(f.clip.state.peer, uos)
  assert.equal(f.clip.state.ignored, 2)
  assert.equal(f.writes, 1)
  assert.deepEqual(f.saved, [{source:uos,id:uos+':event'}])
  assert.deepEqual(f.acks, Array(3).fill({id:'event'}))
})

test('unpairing is distinct from going offline and permanently disables the adaptive route', async t => {
  const f = endpoint(t)
  await f.update(online(hub, false), online(uos))
  await f.update(online(hub))
  assert.equal(f.revoked, 1)
  assert.equal(f.clip.preferred, undefined)
  assert.deepEqual(f.clip.state.peers, [hub])
  await f.update(online(hub, false), online(uos))
  assert.equal(f.clip.state.peer, hub)
  assert.equal(f.clip.state.group, false)
  f.share.forget(hub)
  await f.update(online(uos))
  assert.equal(f.share.settings.clipboard, false)
  assert.equal(f.clip.state.enabled, false)
  assert.equal(f.revoked, 1)
})

test('explicitly forgetting the selected primary during fallback disables clipboard until reauthorised', async t => {
  const f = endpoint(t, uos)
  await f.update(online(hub, false), online(mac))
  assert.equal(f.clip.state.peer, mac)
  f.share.forget(stranger)
  assert.equal(f.revoked, 0)
  f.share.forget(hub)
  assert.equal(f.revoked, 1)
  assert.equal(f.share.settings.clipboard, false)
  await f.update(online(mac))
  await f.update(online(mac), online(hub))
  assert.equal(f.clip.state.enabled, false)
  assert.deepEqual(f.enabled(), [mac])
  assert.deepEqual(f.configs.at(-1), {enabled:false})
})
