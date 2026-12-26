'use strict'

const header = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const maxBytes = 20 * 1024 * 1024

// Read a single encrypted history entry by ID. The renderer never receives the
// source file, embedded metadata, clipboard controls or an image URL.
async function historyImage(history, id, mode, allowed, nativeImage = require('electron').nativeImage) {
  if (typeof id !== 'string' || !id || id.length > 192 || !['thumb','large'].includes(mode)) {
    throw Error('invalid_request')
  }
  if (!allowed()) throw Error('clipboard_locked')
  const row = await history.read(id)
  if (!allowed()) throw Error('clipboard_locked')
  if (row?.mime !== 'image/png') throw Error('clipboard_missing')
  const bytes = row.data
  if (!Buffer.isBuffer(bytes) || bytes.length < 33 || bytes.length > maxBytes ||
      !bytes.subarray(0, header.length).equals(header)) throw Error('clipboard_format')
  const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20)
  if (!w || !h || w > 8192 || h > 8192 || w * h > 12_000_000) throw Error('clipboard_image_limit')

  const thumb = mode === 'thumb'
  const ratio = Math.min(1, (thumb ? 64 : 736) / w, (thumb ? 64 : 480) / h)
  const width = Math.max(1, Math.round(w * ratio)), height = Math.max(1, Math.round(h * ratio))
  let png
  try {
    const image = nativeImage.createFromBuffer(bytes)
    const size = image.getSize()
    if (image.isEmpty() || size.width !== w || size.height !== h) throw Error()
    const scaled = ratio < 1 ? image.resize({width, height, quality:'good'}) : image
    // Strip PNG ancillary chunks even for small images where resize was unnecessary.
    const bitmap = scaled.toBitmap()
    if (bitmap.length !== width * height * 4) throw Error()
    png = nativeImage.createFromBitmap(bitmap, {width, height}).toPNG()
    if (!png.length || png.length > width * height * 5 + 4096) throw Error()
  } catch { throw Error('clipboard_format') }
  if (!allowed()) throw Error('clipboard_locked')
  return {width, height, png:new Uint8Array(png)}
}

module.exports = {historyImage}
