'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {createHistory} = require('../ui/app/clipboard-history.cjs')

const start = Date.UTC(2026, 11, 16)
const retention = 3 * 24 * 60 * 60 * 1000
const text = (data, at = start, source = 'peer-1') => ({mime:'text/plain', data:Buffer.from(data), source, at})
function image() {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  return {mime:'image/png', data:png, source:'local', at:start}
}

// No OS keychain, system clipboard or application profile is used by these tests.
function keyring() {
  const key = crypto.randomBytes(32)
  return {
    isEncryptionAvailable:() => true,
    getSelectedStorageBackend:() => 'gnome_libsecret',
    encryptString(value) {
      const iv = crypto.randomBytes(12)
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), body])
    },
    decryptString(value) {
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, value.subarray(0, 12))
      cipher.setAuthTag(value.subarray(12, 28))
      return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString('utf8')
    }
  }
}

function setup(t) {
  const prefix = path.join(os.tmpdir(), 'ns-clipboard-unit-')
  const directory = fs.mkdtempSync(prefix)
  const root = path.join(directory, 'clipboard-history-v1')
  const instances = []
  const storage = keyring()
  let time = start
  const open = (opts = {}) => {
    const history = createHistory({directory, storage, now:() => time, ...opts})
    instances.push(history)
    return history
  }
  t.after(async () => {
    try { await Promise.all(instances.map(history => history.close())) }
    finally {
      assert.equal(path.dirname(directory), path.resolve(os.tmpdir()))
      assert.ok(directory.startsWith(prefix) && directory.length === prefix.length + 6)
      fs.rmSync(directory, {recursive:true, force:true})
    }
  })
  return {open, directory, root, storage, tick:delta => { time += delta },
    blobs:() => fs.readdirSync(root).filter(name => name.endsWith('.blob')).map(name => path.join(root, name))}
}

test('secure index and encrypted blobs survive restart with only bounded renderer metadata', async t => {
  const {open, root, blobs} = setup(t)
  const history = open()
  assert.equal(history.persistent, true)
  const a = text('合成数据 \t\n'.repeat(90))
  const b = image()
  const id = await history.add({...a, id:'event-one'})
  assert.equal(id, 'event-one')
  const png = await history.add(b)
  assert.ok(png)
  assert.equal(blobs().length, 2)
  for (const item of history.list()) {
    assert.deepEqual(Object.keys(item).sort(), ['at', 'bytes', 'id', 'mime', 'preview', 'source'])
    assert.ok(item.preview.length <= 96 && !/[\r\n\t]/.test(item.preview))
    if (item.mime === 'image/png') assert.ok(item.preview === 'PNG')
  }
  await history.close()
  for (const file of fs.readdirSync(root)) {
    const bytes = fs.readFileSync(path.join(root, file))
    assert.ok(!bytes.includes(a.data.subarray(0, 18)) && !bytes.includes(b.data.subarray(0, 24)))
    assert.ok(!bytes.includes(Buffer.from('event-one')) && !bytes.includes(Buffer.from('peer-1')))
  }
  const resumed = open()
  assert.equal(resumed.list().length, 2)
  assert.ok((await resumed.read(id)).data.equals(a.data))
  assert.ok((await resumed.read(png)).data.equals(b.data))
  assert.ok(await resumed.remove(id))
  assert.ok(!await resumed.remove(id))
  assert.equal(blobs().length, 1)
  assert.ok(await resumed.clear())
  assert.equal(blobs().length, 0)
  await resumed.close()
  assert.equal(open().list().length, 0)
})

test('fallback never creates files; returned bytes and metadata cannot mutate history', async t => {
  const {open, directory, storage} = setup(t)
  for (const blocked of [undefined, 'basic_text', 'unknown', 'locked']) {
    const history = open({storage:{...storage, isEncryptionAvailable:() => blocked !== undefined,
      getSelectedStorageBackend() { if (blocked === 'locked') throw Error(); return blocked }}})
    assert.equal(history.persistent, false)
    const row = image()
    const id = await history.add(row)
    row.data.fill(0)
    history.list()[0].at = 0
    const copy = await history.read(id)
    assert.ok(copy.data.equals(image().data))
    copy.data.fill(0)
    assert.ok((await history.read(id)).data.equals(image().data))
    await history.close()
  }
  assert.equal(fs.readdirSync(directory).length, 0)
})

test('rolling expiration prunes during use and after a long shutdown', async t => {
  const {open, tick, blobs} = setup(t)
  let changes = 0
  const history = open({changed:() => changes++})
  const id = await history.add(image())
  tick(1)
  await history.add(text('unit test', start + 1))
  tick(retention - 2)
  assert.equal(history.list().length, 2)
  tick(1)
  assert.equal(history.list().length, 1)
  assert.ok((await history.read(id)) === null)
  assert.equal(blobs().length, 1)
  assert.equal(changes, 3)
  await history.close()
  tick(1)
  assert.equal(open().list().length, 0)
  assert.equal(blobs().length, 0)
})

test('copies with identical content retain distinct sources, share a blob, and deduplicate event IDs', async t => {
  const {open, tick, blobs} = setup(t)
  const history = open()
  tick(20)
  const [before, after] = await Promise.all([
    history.add({...text('synthetic'), id:'first'}),
    history.add({...text('synthetic', start + 20, 'peer-2'), id:'second'})
  ])
  assert.equal(history.list().length, 2)
  assert.equal(blobs().length, 1)
  assert.equal((await history.read(before)).source, 'peer-1')
  assert.equal((await history.read(after)).source, 'peer-2')
  assert.equal(await history.add({...text('different'), id:after}), null)
  assert.equal(await history.add({...text('synthetic', start + 20, 'peer-2'), id:after}), after)
  assert.equal(history.list().length, 2)
  assert.equal(history.list()[0].at, start + 20)
  await history.remove(after)
  assert.equal(blobs().length,1)
  assert.ok(await history.read(before))
  await history.remove(before)
  assert.equal(blobs().length,0)
})

test('reject unsupported formats, password-like content and invalid metadata; cap item count', async t => {
  const {open} = setup(t)
  const history = open({storage:null})
  const seed = text('test')
  for (const item of [
    text('aB12!_34'), text(''), {...seed, data:Buffer.from([255])}, {...seed, mime:'text/html'},
    {...seed, mime:'image/png'}, {...seed, id:'../bad'}, {...seed, at:start - retention},
    {...seed, at:start + 3600000}, {...seed, data:Buffer.alloc(20 * 1024 * 1024 + 1)}
  ]) assert.ok((await history.add(item)) === null)
  for (let i = 0; i < 134; i++) await history.add({...text('item ' + i), id:'row-' + i})
  assert.equal(history.list().length, 128)
  assert.ok((await history.read('row-5')) === null)
  assert.ok(await history.read('row-6'))
})

test('decryption happens on selection and fails closed on altered ciphertext or unavailable key', async t => {
  const {open, blobs, root} = setup(t)
  const history = open()
  const id = await history.add(image())
  await history.close()
  const before = fs.readFileSync(path.join(root, 'index.enc'))
  const wrongKey = open({storage:keyring()})
  assert.equal(wrongKey.persistent, false)
  await wrongKey.add(text('ephemeral'))
  await wrongKey.close()
  assert.ok(before.equals(fs.readFileSync(path.join(root, 'index.enc'))))
  const [file] = blobs()
  const hidden = file + '.held'
  fs.renameSync(file, hidden)
  const resumed = open()
  assert.equal(resumed.list().length, 1)
  fs.renameSync(hidden, file)
  assert.ok((await resumed.read(id)).data.equals(image().data))
  const bytes = fs.readFileSync(file)
  bytes[bytes.length - 1] ^= 1
  fs.writeFileSync(file, bytes)
  assert.ok((await resumed.read(id)) === null)
})

test('failed first encryption retains an in-memory copy without a cleartext index or orphan blob', async t => {
  const {open, root, storage} = setup(t)
  for (const encryptString of [() => { throw Error('locked') }, value => Buffer.from(value)]) {
    const history = open({storage:{...storage, encryptString}})
    const id = await history.add(image())
    assert.equal(history.persistent, false)
    assert.ok((await history.read(id)).data.equals(image().data))
    assert.equal(fs.readdirSync(root).length, 0)
    await history.close()
  }
})

test('a failed index replacement preserves the last committed history', async t => {
  const {open, storage, blobs} = setup(t)
  const active = {...storage}
  const history = open({storage:active})
  const first = await history.add(image())
  active.encryptString = () => { throw Error('locked') }
  await assert.rejects(history.add(text('not committed')), /clipboard_history_storage/)
  assert.equal(blobs().length, 1)
  await history.close()
  const restored = open()
  assert.equal(restored.list().length, 1)
  assert.ok((await restored.read(first)).data.equals(image().data))
})

test('idle expiration removes body files without a list request or continuous polling', async t => {
  const {open, tick, blobs} = setup(t)
  const history = open()
  await history.add(text('near expiration', start - retention + 10))
  tick(10)
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(blobs().length, 0)
  assert.equal(history.list().length, 0)
})

test('memory mode evicts old payloads before exceeding the byte budget', async t => {
  const {open} = setup(t)
  const history = open({storage:null})
  const data = Buffer.alloc(12 * 1024 * 1024 + 1, 97)
  const first = await history.add({mime:'text/plain', source:'local', data})
  data[0]++
  const second = await history.add({mime:'text/plain', source:'local', data})
  assert.ok(first && second && first !== second)
  assert.equal(history.list().length, 1)
  assert.equal(history.list()[0].id, second)
})

test('encrypted history spans pages without exposing the full index to the renderer', async t => {
  const {open, blobs} = setup(t)
  const history = open()
  for (let i=0; i<130; i++) await history.add({...text('same content'), id:'repeat-'+i})
  assert.equal(blobs().length,1)
  assert.equal(history.page().rows.length,24)
  assert.equal(history.page().total,130)
  assert.equal(history.page().pages,6)
  assert.equal(history.page(5).rows.at(-1).id,'repeat-0')
  assert.equal(history.page(55).page,5)
  assert.throws(()=>history.page(-1),/invalid_request/)
  await history.close()
  const next = open()
  assert.equal(next.page(5).rows.length,10)
  await next.clear()
  assert.equal(blobs().length,0)
})
