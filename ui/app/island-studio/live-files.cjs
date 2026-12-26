'use strict';

const path = require('node:path');
const {randomUUID} = require('node:crypto');

const peerId = id => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id);
const taskId = id => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
const number = n => Number.isSafeInteger(n) && n > 0 ? n : 0;
const items = rows => Array.isArray(rows) ? rows : [];
const terminal = new Set(['completed','failed','cancelled','declined','expired','paused']);
const active = new Set(['preparing','offered','sending','receiving','waiting','transferring','retrying','verifying']);

function label(value) {
  if (typeof value !== 'string') return '';
  return path.win32.basename(value).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 255);
}

// Status also contains pairing codes, destination paths and network addresses.
// Construct a fresh, narrow view instead of forwarding or logging the response.
function snapshot(state) {
  const peers = items(state?.peers).filter(p => peerId(p?.id)).map(p => ({
    id: p.id, name: label(p.name), online: p.online === true
  }));
  const names = new Map(peers.map(p => [p.id, p.name]));
  const incoming = [], running = [], recent = [];
  const sorted = items(state?.transfers).slice().sort((a,b) => number(b?.updated) - number(a?.updated));
  for (const t of sorted) {
    if (!taskId(t?.id) || !['send','receive'].includes(t.direction)) continue;
    if (!active.has(t.state) && !terminal.has(t.state)) continue;
    const group = terminal.has(t.state) ? recent
      : t.direction === 'receive' && t.state === 'offered' ? incoming : running;
    if (group === recent && recent.length >= 3) continue;
    const files = items(t.names), bytes = number(t.total);
    group.push({
      id: t.id, peer: names.get(t.peer) || '', name: label(files[0]),
      count: number(t.item_count) || files.length, bytes,
      progress: t.state === 'completed' ? 100 : bytes ? Math.min(100, Math.floor(number(t.done) * 100 / bytes)) : 0,
      direction: t.direction, state: t.state
    });
  }
  return {peers, transfers:[...incoming, ...running, ...recent]};
}

function createFiles({core, stage, receive}) {
  let pending;
  const deciding = new Set();

  function select(paths) {
    pending = undefined;
    if (!Array.isArray(paths) || !paths.length || paths.length > 64) throw Error('too_many_files');
    const copy = [...paths];
    if (!copy.every(p => typeof p === 'string' && path.isAbsolute(p) && !p.includes('\0'))) throw Error('invalid_selection');
    let files;
    try { files = stage(copy.slice()).files; }
    catch (error) { throw Error(error.message === 'files_only' ? 'files_only' : 'invalid_selection'); }
    if (!Array.isArray(files) || files.length !== copy.length) throw Error('invalid_selection');
    // The desktop has a separate selection store. Never expose or accept one
    // of its tokens. A new drop supersedes even an in-flight status check.
    const id = randomUUID();
    pending = {id, paths:copy, expires:Date.now() + 3600000};
    return {id, name:label(files[0].name), count:files.length,
      bytes:files.reduce((n,f) => n + number(f.size), 0), folder:files.some(f => f.folder === true)};
  }

  async function send(selectionId, peer) {
    if (!pending || pending.id !== selectionId || pending.expires <= Date.now()) throw Error('selection_expired');
    if (!peerId(peer)) throw Error('not_authorized');
    const chosen = pending;
    if (chosen.sending) throw Error('selection_expired');
    chosen.sending = true;
    let status;
    try { status = await core.call('status'); }
    finally { chosen.sending = false; }
    const destination = items(status.peers).find(p => p?.id === peer);
    if (!destination) throw Error('not_authorized');
    if (destination.online !== true) throw Error('peer_offline');
    if (chosen !== pending || chosen.expires <= Date.now()) throw Error('selection_expired');
    // Consume before dispatch, including ambiguous RPC timeouts. Never retry a
    // send automatically: the core may have already accepted the offer.
    pending = undefined;
    const result = await core.call('send', {peer, paths:chosen.paths});
    if (!taskId(result?.id)) throw Error('invalid_response');
    return {id:result.id};
  }

  async function decide(id, accept) {
    if (!taskId(id) || typeof accept !== 'boolean') throw Error('invalid_task_state');
    if (deciding.has(id) || receive.choosing?.has(id)) throw Error('receive_choosing');
    deciding.add(id);
    try {
      const status = await core.call('status');
      const offer = items(status.transfers).find(t => t?.id === id && t.direction === 'receive' && t.state === 'offered');
      if (!offer) throw Error('invalid_task_state');
      if (receive.choosing?.has(id)) throw Error('receive_choosing');
      if (accept) {
        if (!peerId(offer.peer) || !items(status.peers).some(p => p?.id === offer.peer)) throw Error('not_authorized');
        const result = await receive.accept(id);
        return result?.accepted === true ? {accepted:true} : {cancelled:true};
      }
      await core.call('decide', {id, accept:false});
      return {accepted:false};
    } finally {
      deciding.delete(id);
    }
  }

  async function open(id) {
    if (!taskId(id)) throw Error('task_missing');
    // Receive.open rechecks the direction, completion and destination with the
    // core and opens its recorded directory. No caller-supplied paths.
    await receive.open(id);
    return true;
  }

  return {snapshot, stage:select, send, decide, open};
}

module.exports = {createFiles};
