'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {historyImage} = require('../ui/app/island-studio/clip-images.cjs')

// No Electron session, network, system clipboard or profile is needed here.
function fixture(width = 1920, height = 1080) {
  const data = Buffer.alloc(64)
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(data)
  data.writeUInt32BE(width, 16)
  data.writeUInt32BE(height, 20)
  const row = {id:'test', mime:'image/png', data}
  const stats = {reads:0, decodes:0}
  const image = (w, h) => ({
    getSize:() => ({width:w, height:h}), isEmpty:() => false,
    resize:opts => image(opts.width, opts.height), toBitmap:() => Buffer.alloc(w*h*4)
  })
  const native = {
    createFromBuffer() { stats.decodes++; return image(width, height) },
    createFromBitmap() { return {toPNG:() => Buffer.alloc(19)} }
  }
  const history = {read:async id => { stats.reads++; return id === row.id ? row : null }}
  const load = (mode, allowed = () => true, id = row.id) => historyImage(history, id, mode, allowed, native)
  return {load, row, stats, native}
}

test('image bridge projects a bounded, newly encoded PNG without original metadata', async () => {
  const {load} = fixture()
  const thumb = await load('thumb')
  assert.deepEqual(Object.keys(thumb).sort(), ['height','png','width'])
  assert.equal(thumb.width, 64)
  assert.equal(thumb.height, 36)
  assert.equal(thumb.png.byteLength, 19)
  const large = await load('large')
  assert.equal(large.width, 736)
  assert.equal(large.height, 414)
  const tall = await fixture(200, 1200).load('large')
  assert.equal(tall.width, 80)
  assert.equal(tall.height, 480)
  const small = await fixture(12, 8).load('thumb')
  assert.equal(small.width, 12)
  assert.equal(small.png.byteLength, 19)
})

test('no payload read for invalid requests; lock before or during a read prevents decode', async () => {
  const {load, stats} = fixture()
  await assert.rejects(load('original'), /invalid_request/)
  await assert.rejects(load('thumb', () => false), /clipboard_locked/)
  assert.equal(stats.reads, 0)
  await assert.rejects(load('large', () => !stats.reads), /clipboard_locked/)
  assert.equal(stats.decodes, 0)
  await assert.rejects(load('large', () => !stats.decodes), /clipboard_locked/)
})

test('expired, non-image, malformed and oversized records never reach the native parser', async () => {
  const {load, row, stats} = fixture()
  await assert.rejects(load('thumb', () => true, 'removed'), /clipboard_missing/)
  row.mime = 'text/plain'
  await assert.rejects(load('thumb'), /clipboard_missing/)
  row.mime = 'image/png'
  row.data[0] = 0
  await assert.rejects(load('large'), /clipboard_format/)
  assert.equal(stats.decodes, 0)
  for (const [w,h] of [[0, 20], [8193, 1], [6000, 3000]]) {
    const sample = fixture(w, h)
    await assert.rejects(sample.load('thumb'), /clipboard_image_limit/)
    assert.equal(sample.stats.decodes, 0)
  }
})

test('decoder dimensions and bounded output must match the image request', async () => {
  const {load, row, native} = fixture()
  row.data.writeUInt32BE(1024, 16)
  await assert.rejects(load('thumb'), /clipboard_format/)
  row.data.writeUInt32BE(1920, 16)
  native.createFromBitmap = () => ({toPNG:() => Buffer.alloc(65536)})
  await assert.rejects(load('thumb'), /clipboard_format/)
})
