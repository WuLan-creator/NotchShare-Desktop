'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHmac} = require('node:crypto');
const {parseConnection, parseSnapshot, isDemo} = require('./monitor-contract.cjs');
const {readSnapshot, validateToken, checkEcho, transportError} = require('./monitor-transport.cjs');

const MAX_SOURCES = 12, MAX_ACTIVE = 2, MAX_STORE = 4 * 1024 * 1024;
const MAX_SEALED = 32 * 1024, PREVIEW_MS = 120000, MAX_RECEIPTS = 16;
const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/;
const fail = code => { throw Error(code); };
const same = (a, b) => a.transport === b.transport && a.endpoint === b.endpoint;
const expires = s => Date.parse(s.observed_at) + s.ttl_seconds * 1000;
const selection = a => Array.isArray(a) && a.length <= 64 &&
  a.every(id => typeof id === 'string' && ITEM_ID.test(id)) && new Set(a).size === a.length;
const nextPoll = s => Date.now() + Math.min(300000, Math.max(15000, (expires(s) - Date.now()) * 0.8));

function readStore(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_STORE) fail('storage_error');
    const buf = Buffer.alloc(stat.size);
    let filled = 0;
    while (filled < buf.length) {
      const n = fs.readSync(fd, buf, filled, buf.length - filled, null);
      if (!n) fail('storage_error');
      filled += n;
    }
    if (fs.readSync(fd, Buffer.alloc(1), 0, 1, null)) fail('storage_error');
    return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(buf));
  } finally { fs.closeSync(fd); }
}
function atomic(file, doc) {
  const body = JSON.stringify(doc);
  if (Buffer.byteLength(body) > MAX_STORE) fail('storage_error');
  const temp = file + '.' + randomUUID() + '.tmp';
  let owned = false;
  try {
    const fd = fs.openSync(temp, 'wx', 0o600);
    owned = true;
    try { fs.writeFileSync(fd, body); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
    owned = false;
  } finally { if (owned) fs.unlinkSync(temp); }
}
function requireStore(storage) {
  try {
    if (storage?.isEncryptionAvailable() !== true) fail('credential_locked');
    const backend = storage.getSelectedStorageBackend?.();
    if (['basic_text','unknown'].includes(backend) || (process.platform === 'linux' &&
        !['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(backend))) fail('credential_locked');
  } catch { fail('credential_locked'); }
}
// Binding the secret to the source prevents an edited profile from forwarding the
// old token to a different publisher. Only the sealed bytes are written to disk.
function seal(storage, id, c, token) {
  if (!token) return '';
  requireStore(storage);
  try {
    const bytes = storage.encryptString(JSON.stringify([id, c.transport, c.endpoint, token]));
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_SEALED * 0.75) fail('credential_locked');
    return bytes.toString('base64');
  } catch { fail('credential_locked'); }
}
function unseal(storage, row) {
  if (!row.sealed) return '';
  requireStore(storage);
  try {
    const [id, transport, endpoint, token] = JSON.parse(storage.decryptString(Buffer.from(row.sealed, 'base64')));
    if (id !== row.id || transport !== row.connection.transport || endpoint !== row.connection.endpoint || !token) fail('credential_locked');
    validateToken(row.connection, token);
    return token;
  } catch { fail('credential_locked'); }
}

class MonitorSources {
  #file; #storage; #online; #changed; #transport;
  #rows = new Map(); #receipts = new Map(); #key = randomBytes(32); #active = new Set();
  #closed = false; #unreadable = false; #timer = null;

  // transport is a trusted main-process test seam. IPC input is only ever passed
  // to the public methods and cannot select or configure the implementation.
  constructor({directory, storage, isOnline = () => true, changed = () => {}, transport = readSnapshot}) {
    this.#file = path.join(directory, 'monitor-sources.json');
    this.#storage = storage;
    this.#online = isOnline;
    this.#changed = changed;
    this.#transport = transport;
    try {
      const doc = readStore(this.#file);
      if (doc?.version !== 1 || !Array.isArray(doc.sources) || doc.sources.length > MAX_SOURCES) fail('storage_error');
      for (const raw of doc.sources) {
        const {id, selected, sealed} = raw;
        const connection = parseConnection(raw.connection);
        if (typeof id !== 'string' || !UUID.test(id) || this.#rows.has(id) ||
            [...this.#rows.values()].some(r => same(r.connection, connection)) ||
            (selected !== null && !selection(selected)) ||
            typeof sealed !== 'string' || sealed.length > MAX_SEALED ||
            Buffer.from(sealed, 'base64').toString('base64') !== sealed || (isDemo(connection) && sealed)) fail('storage_error');
        let snapshot = null, error = '';
        try { if (raw.snapshot !== null) snapshot = parseSnapshot(raw.snapshot); }
        catch { error = 'invalid_snapshot'; }
        this.#rows.set(id, {id, connection, sealed, selected, snapshot, error, due:0, failures:0});
      }
    } catch (err) {
      this.#rows.clear();
      this.#unreadable = err.code !== 'ENOENT';
    }
  }
  #open() {
    if (this.#closed) fail('closed');
  }
  #ready() {
    this.#open();
    if (this.#unreadable) fail('storage_error');
  }
  #row(id) {
    this.#ready();
    return this.#rows.get(id) || fail('missing');
  }
  #save(rows) {
    try {
      atomic(this.#file, {version:1, sources:Array.from(rows, ({id, connection, sealed, selected, snapshot}) =>
        ({id, connection, sealed, selected, snapshot}))});
    } catch { fail('storage_error'); }
  }
  #saveRow(row, patch) {
    this.#save(Array.from(this.#rows.values(), r => r === row ? {...r, ...patch} : r));
    Object.assign(row, patch);
  }
  #notify() { if (!this.#closed) this.#changed(); }
  #ticket(c, token) {
    return createHmac('sha256', this.#key).update(JSON.stringify([c.transport, c.endpoint, c.title ?? null, token])).digest('hex');
  }
  #eligible(c) {
    this.#ready();
    if ([...this.#rows.values()].some(r => same(c, r.connection))) fail('duplicate');
    if (this.#rows.size >= MAX_SOURCES) fail('limit');
  }
  #run(fn, owner) {
    if (this.#active.size >= MAX_ACTIVE) return Promise.reject(Error('busy'));
    const ctl = new AbortController();
    this.#active.add(ctl);
    if (owner) owner.controller = ctl;
    return Promise.resolve().then(() => {
      if (ctl.signal.aborted) fail('cancelled');
      return fn(ctl.signal);
    }).finally(() => {
      this.#active.delete(ctl);
      if (owner) owner.controller = null;
    });
  }
  async #fetch(c, token, signal) {
    if (!isDemo(c) && !this.#online()) fail('offline');
    let snapshot;
    try {
      snapshot = parseSnapshot(await this.#transport(c, token, signal));
      checkEcho(snapshot, token);
    } catch (err) { fail(signal.aborted ? 'cancelled' : transportError(err)); }
    if (signal.aborted) fail('cancelled');
    return snapshot;
  }
  async preview(input, token = '') {
    this.#open();
    const c = parseConnection(input);
    validateToken(c, token);
    if (token) requireStore(this.#storage);
    const key = this.#ticket(c, token);
    this.#receipts.delete(key);
    return this.#run(async signal => {
      const snapshot = await this.#fetch(c, token, signal);
      if (signal.aborted) fail('cancelled');
      for (const [k, receipt] of this.#receipts) if (receipt.expiry <= Date.now()) this.#receipts.delete(k);
      if (this.#receipts.size >= MAX_RECEIPTS) this.#receipts.delete(this.#receipts.keys().next().value);
      this.#receipts.set(key, {expiry:Date.now() + PREVIEW_MS, ids:snapshot.items.map(i => i.id)});
      return snapshot;
    });
  }
  async add(input, token = '', itemIds) {
    const c = parseConnection(input);
    validateToken(c, token);
    this.#eligible(c);
    const key = this.#ticket(c, token);
    const receipt = this.#receipts.get(key);
    if (!receipt || receipt.expiry <= Date.now()) fail('preview_required');
    if (itemIds !== undefined && (!selection(itemIds) || itemIds.some(id => !receipt.ids.includes(id)))) fail('invalid_selection');
    const selected = itemIds === undefined ? null : [...itemIds];
    return this.#run(async signal => {
      if (this.#receipts.get(key) !== receipt || receipt.expiry <= Date.now()) fail('preview_required');
      this.#receipts.delete(key);
      const id = randomUUID();
      const sealed = seal(this.#storage, id, c, token);
      const snapshot = await this.#fetch(c, token, signal);
      if (signal.aborted) fail('cancelled');
      this.#eligible(c); // Another add may have finished while this one was reading.
      if (selected?.some(key => !snapshot.items.some(item => item.id === key))) fail('invalid_selection');
      const row = {id, connection:c, sealed, selected, snapshot, error:'', failures:0, due:nextPoll(snapshot)};
      this.#save([...this.#rows.values(), row]);
      this.#rows.set(id, row);
      this.#notify();
      return true;
    });
  }
  refresh(id) {
    const row = this.#row(id);
    if (row.task) return row.task;
    if (this.#active.size >= MAX_ACTIVE) return Promise.reject(Error('busy'));
    row.task = this.#run(async signal => {
      try {
        const snapshot = await this.#fetch(row.connection, unseal(this.#storage, row), signal);
        if (signal.aborted) fail('cancelled');
        if (row.snapshot && Date.parse(snapshot.observed_at) < Date.parse(row.snapshot.observed_at)) fail('invalid_snapshot');
        if (JSON.stringify(row.snapshot) !== JSON.stringify(snapshot)) this.#saveRow(row, {snapshot});
        row.error = ''; row.failures = 0; row.due = nextPoll(snapshot);
        return true;
      } catch (err) {
        if (signal.aborted) fail('cancelled');
        row.error = ['offline','storage_error','credential_locked'].includes(err.message) ? err.message : transportError(err);
        row.failures = Math.min(6, row.failures + 1);
        row.due = Date.now() + Math.min(300000, 15000 * 2 ** (row.failures - 1));
        fail(row.error);
      }
    }, row).finally(() => {
      row.task = null;
      if (this.#rows.has(id)) this.#notify();
    });
    this.#notify();
    return row.task;
  }
  remove(id) {
    const row = this.#row(id);
    this.#save([...this.#rows.values()].filter(r => r !== row));
    this.#rows.delete(id);
    row.controller?.abort();
    this.#notify();
    return true;
  }
  select(id, itemIds) {
    const row = this.#row(id);
    if (!selection(itemIds) || itemIds.some(key => !row.snapshot?.items.some(item => item.id === key))) fail('invalid_selection');
    this.#saveRow(row, {selected:[...itemIds]});
    this.#notify();
    return true;
  }
  view() {
    if (this.#unreadable) fail('storage_error');
    const now = Date.now();
    return {sources:Array.from(this.#rows.values(), row => {
      const {id, connection:c, snapshot} = row;
      const ids = snapshot?.items.map(item => item.id) ?? [];
      return {id, title:c.title ?? snapshot?.title ?? new URL(c.endpoint).hostname, endpoint:c.endpoint, transport:c.transport,
        selected:ids.filter(key => row.selected === null || row.selected.includes(key)),
        snapshot:snapshot && structuredClone(snapshot), error:row.error, stale:!snapshot || expires(snapshot) <= now, checking:!!row.task};
    })};
  }
  #tick() {
    // Oldest due first, no unbounded queue, one outstanding operation per source.
    for (const row of [...this.#rows.values()].sort((a,b) => a.due - b.due)) {
      if (this.#active.size >= MAX_ACTIVE || row.due > Date.now() || this.#closed) break;
      if (!row.task) this.refresh(row.id).catch(() => {}); // refresh records the stable UI error.
    }
  }
  start() {
    this.#open();
    if (this.#timer || this.#unreadable) return;
    this.#timer = setInterval(() => this.#tick(), 1000);
    this.#timer.unref();
    this.#tick();
  }
  close() {
    this.#closed = true;
    clearInterval(this.#timer);
    this.#timer = null;
    for (const ctl of this.#active) ctl.abort();
    this.#receipts.clear();
    this.#key.fill(0);
  }
}
module.exports = {MonitorSources};
