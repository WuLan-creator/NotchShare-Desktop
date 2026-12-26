'use strict';
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const {createHash,randomUUID} = require('node:crypto');
const {atomic} = require('../updater/common.cjs');
const {siteOps} = require('./site-ops.cjs');

// ModuleHost merges snapshot() into its raw view, preserving reasonLabels and
// optional detailFields on feed-* servers. action('module_action', {module,
// name, data}) accepts only human submit/refresh. The host handles shown/later.
const CONNECTION = 'notchshare.website.v1';
const TEMPLATE = 'notchshare.template.v1';
const FIELDS = new Set(['component','last_success_at','next_expected_at','http_status','latency_ms','consecutive_failures']);
const REQUEST_STATES = new Set(['pending','recognizing','shown','submitted','verifying','accepted','rejected','refreshed','expired','cancelled','handled_elsewhere']);
const REFRESH_OUTCOMES = new Set(['verified','confirmation_required','no_new_code','request_failed','timed_out']);
const MAX_FEEDS = 8;
const PREVIEW_MS = 600000;
const TIMEOUT_MS = 8000;
const FILE_BYTES = 65536;
const OBSERVATIONS_BYTES = 4 * 1024 * 1024;
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(value);
const feedId = value => typeof value === 'string' && /^feed-[a-f0-9-]{36}$/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const scopesFor = manual => manual ? ['status','manual'] : ['status'];
const interval = feed => feed.config.manual ? 2000 : 60000;
const tokenValid = value => typeof value === 'string' && value.length <= 4096 && /^[A-Za-z0-9._~+/-]+=*$/.test(value);

// External error strings, response bodies, paths and credentials never become UI errors.
class FeedError extends Error {
  constructor(message, code = 'server_ops_request_failed') { super(message); this.code = code; }
}
const configError = () => new FeedError('网站连接或展示模板格式无效。');
const locked = () => new FeedError('系统凭据库不可用，或凭据与网站连接不匹配。', 'server_ops_not_authorized');
const storageError = () => new FeedError('无法读取或保存网站连接设置。', 'server_ops_storage');
const invalidResponse = () => new FeedError('网站响应格式无效。', 'server_ops_protocol');
const unavailable = () => new FeedError('网站连接已移除或不可用。', 'server_ops_offline');

function label(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit ||
      /[<>\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value)) throw configError();
  return value.trim();
}
function endpoint(value) {
  if (typeof value !== 'string' || value.length > 1024 || !/^https:\/\/[^/]+\/.*$/i.test(value) ||
      !value.endsWith('/') || /[\s\\?#@\x00-\x1f\x7f]/.test(value) || /%(?:2f|5c|2e|00)/i.test(value) ||
      /\/\.{1,2}\//.test(value)) throw new FeedError('网站接口须为以 / 结尾且不含凭据、查询或片段的 HTTPS 地址。');
  try { return new URL(value).href; } catch { throw configError(); }
}
function manualScope(scopes) {
  if (!Array.isArray(scopes) || !scopes.includes('status') ||
      scopes.length !== (scopes.includes('manual') ? 2 : 1)) throw configError();
  return scopes.includes('manual');
}
function templateOf(raw) {
  if (!record(raw) || raw.schema !== TEMPLATE ||
      Object.keys(raw).some(key => !['schema','title','reasons','fields'].includes(key))) throw configError();
  const template = {schema:TEMPLATE, reasons:Object.create(null)};
  if (Object.hasOwn(raw, 'title')) template.title = label(raw.title, 128);
  if (Object.hasOwn(raw, 'reasons')) {
    if (!record(raw.reasons) || Object.keys(raw.reasons).length > 128) throw configError();
    for (const [code, value] of Object.entries(raw.reasons)) {
      if (!validId(code) || code === 'prototype' || Object.hasOwn(Object.prototype, code)) throw configError();
      template.reasons[code] = label(value, 256);
    }
  }
  if (Object.hasOwn(raw, 'fields')) {
    if (!Array.isArray(raw.fields) || raw.fields.some(key => !FIELDS.has(key)) ||
        new Set(raw.fields).size !== raw.fields.length) throw configError();
    template.fields = [...raw.fields];
  }
  return template;
}
async function readSelected(file) {
  if (typeof file !== 'string' || path.extname(file).toLowerCase() !== '.json') throw configError();
  let handle;
  try {
    handle = await fs.promises.open(file, 'r');
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > FILE_BYTES) throw configError();
    const bytes = Buffer.alloc(stat.size);
    const {bytesRead} = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stat.size) throw configError();
    return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch { throw new FeedError('无法读取所选 JSON 文件，或文件超过 64 KiB。'); }
  finally { await handle?.close(); }
}
function connection(documents) {
  const raw = documents.find(item => item?.schema === CONNECTION);
  if (!raw || Object.keys(raw).some(key => !['schema','name','endpoint','template','grant','scopes'].includes(key))) throw configError();
  const inline = Object.hasOwn(raw, 'template');
  if (documents.length !== (inline ? 1 : 2)) throw configError();
  const template = templateOf(inline ? raw.template : documents.find(item => item?.schema === TEMPLATE));
  const manual = manualScope(raw.scopes);
  if ((manual || Object.hasOwn(raw, 'grant')) &&
      (typeof raw.grant !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(raw.grant))) throw configError();
  const preview = {id:'feed-' + randomUUID(), name:label(raw.name, 128), endpoint:endpoint(raw.endpoint), manual};
  if (raw.grant && JSON.stringify([preview, template]).includes(raw.grant)) throw configError();
  return {preview, template, grant:raw.grant};
}

// Fixed routes use an isolated TLS pool without browser cookies, redirects or POST retries.
async function exchange(base, route, {agent, token, body, signal, etag}) {
  const maxBytes = route === 'snapshot' ? 4 * 1024 * 1024 : 16384;
  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  const headers = {Accept:'application/json'};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (etag) headers['If-None-Match'] = etag;
  if (body) headers['Content-Type'] = 'application/json';
  try {
    return await new Promise((resolve, reject) => {
      const request = https.request(base + route, {
        method:body ? 'POST' : 'GET', headers, agent, rejectUnauthorized:true,
        minVersion:'TLSv1.2', maxHeaderSize:16384, signal:AbortSignal.any([signal, deadline]),
      }, response => {
        const fail = error => { reject(error); response.destroy(); };
        const status = response.statusCode;
        const tag = response.headers.etag;
        if (status === 304) {
          if (!etag || (tag !== undefined && tag !== etag)) return fail(invalidResponse());
          response.on('error', reject);
          response.on('end', () => resolve({notModified:true}));
          response.resume();
          return;
        }
        if (status >= 300 && status < 400) return fail(new FeedError('网站接口发生重定向，已停止请求。'));
        if (status < 200 || status >= 300) {
          const actionCode = route === 'action' && {
            410:'server_ops_expired', 409:'server_ops_handled', 503:'server_ops_unavailable',
          }[status];
          const code = actionCode || ([401,403].includes(status) ? 'server_ops_not_authorized' : 'server_ops_request_failed');
          return fail(new FeedError('网站拒绝请求（HTTP ' + status + '）。', code));
        }
        if (Number(response.headers['content-length']) > maxBytes) return fail(invalidResponse());
        let size = 0;
        const chunks = [];
        response.on('error', reject);
        response.on('aborted', () => reject(Error()));
        response.on('data', chunk => {
          size += chunk.length;
          if (size > maxBytes) return fail(invalidResponse());
          chunks.push(chunk);
        });
        response.on('end', () => {
          try {
            const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const safeTag = /^"[0-9a-f]{64}"$/.test(tag) && (!token || !tag.includes(token));
            resolve({value, etag:safeTag ? tag : undefined});
          }
          catch { reject(invalidResponse()); }
        });
      });
      request.on('error', reject);
      request.end(body ? JSON.stringify(body) : undefined);
    });
  } catch (error) {
    if (error instanceof FeedError) throw error;
    if (signal.aborted) throw unavailable();
    if (deadline.aborted || error.code === 'ETIMEDOUT') throw new FeedError('网站请求超时。', 'server_ops_offline');
    throw new FeedError('无法建立安全的网站连接。', 'server_ops_offline');
  }
}

function manualRequest(raw, server) {
  if (!validId(raw?.id) || !Number.isSafeInteger(raw.revision) || raw.revision < 0 ||
      !REQUEST_STATES.has(raw.state) || !Number.isSafeInteger(raw.expires) ||
      !Number.isSafeInteger(raw.failures) || raw.failures < 0) throw invalidResponse();
  const request = {server, id:raw.id, revision:raw.revision, state:raw.state, expires:raw.expires,
    failures:raw.failures, auto_allowed:false, auto_refresh_allowed:false, auto_attempts:0};
  for (const key of ['job_id','job_name','handled_by','window_id']) {
    if (typeof raw[key] === 'string') request[key] = raw[key].slice(0, 128);
  }
  for (const key of ['opened_at','window_expires','refresh_command_until']) {
    if (Number.isSafeInteger(raw[key])) request[key] = raw[key];
  }
  if (REFRESH_OUTCOMES.has(raw.refresh_outcome)) request.refresh_outcome = raw.refresh_outcome;
  if (raw.refresh_timed_out === true) request.refresh_timed_out = true;
  if (['server_ops_expired','server_ops_request_failed'].includes(raw.error)) request.error = raw.error;
  if (raw.image_base64) {
    if (!['image/png','image/jpeg'].includes(raw.image_mime) ||
        typeof raw.image_base64 !== 'string' || raw.image_base64.length > 349528) throw invalidResponse();
    // ModuleHost validates base64, file signature and image dimensions before display.
    request.image_mime = raw.image_mime;
    request.image_base64 = raw.image_base64;
  }
  return request;
}
function siteObservations(raw, now) {
  const ops = siteOps(raw, true, now);
  if (ops.status !== 'ok') throw invalidResponse();
  // Never route feed incidents into native alerts, repair leases or Codex.
  // Re-evaluate freshness downstream against the original timestamps, even on 304.
  const sites = ops.sites.map(({stale, display_status, ...site}) => site);
  return {schema_version:1,inventory_total:sites.length,
    inventory_revision:ops.inventory_revision, sites, incidents:[], repairs:[]};
}
function observations(raw, config, now) {
  if (raw?.schema !== 'notchshare.snapshot.v1' || typeof raw.manual_online !== 'boolean' ||
      !Array.isArray(raw.requests) || raw.requests.length > 8) throw invalidResponse();
  const ops = siteObservations(raw.site_ops, now);
  const manual = config.manual && raw.manual_online;
  const requests = [];
  if (config.manual) {
    for (const item of raw.requests) {
      const request = manualRequest(item, config.id);
      if (!manual) {
        if (['pending','shown','rejected','recognizing'].includes(request.state)) continue;
        delete request.image_base64;
        delete request.image_mime;
      }
      requests.push(request);
    }
  }
  if (new Set(requests.map(r => r.id)).size !== requests.length) throw invalidResponse();
  return {manual, requests, ops};
}
function makeFeed(config) {
  const {id, endpoint, manual, sealed} = config;
  const binding = createHash('sha256').update(JSON.stringify([id,endpoint,manual,sealed])).digest('hex');
  return {config, binding, saved:null, error:'', cache:null, next:0, refreshed:0, etag:undefined, poll:null, post:null};
}
function savedObservations(ops) {
  return {...ops, sites:ops.sites.map(({reason_text, ...site}) => site)};
}
function currentRequest(request, seconds) {
  const value = {...request};
  if (['pending','shown','rejected','recognizing'].includes(value.state) &&
      Math.min(value.expires, value.window_expires ?? Infinity) <= seconds) value.state = 'expired';
  if (!['pending','shown','rejected'].includes(value.state) || value.failures >= 3) {
    delete value.image_mime;
    delete value.image_base64;
  }
  return value;
}

class WebsiteFeeds {
  constructor({directory, safeStorage, platform = process.platform, now = Date.now}) {
    this.file = path.join(directory, 'website-feeds.json');
    this.observationFile = path.join(directory, 'website-observations.json');
    this.storage = safeStorage;
    this.platform = platform;
    this.agent = new https.Agent({keepAlive:true,maxSockets:2,maxTotalSockets:MAX_FEEDS*2,maxFreeSockets:1,timeout:15000});
    this.now = now;
    this.feeds = new Map();
    this.enrolling = new Map();
    this.closed = false;
    try {
      if (fs.statSync(this.file).size > 2 * 1024 * 1024) throw storageError();
      const store = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (store.version !== 1 || !Array.isArray(store.feeds) || store.feeds.length > MAX_FEEDS) throw storageError();
      for (const item of store.feeds) {
        const {id, manual, sealed} = item;
        if (!feedId(id) || this.feeds.has(id) || typeof manual !== 'boolean' ||
            typeof sealed !== 'string' || sealed.length > 32768 || (manual && !sealed)) throw storageError();
        const config = {id, manual, sealed, name:label(item.name,128), endpoint:endpoint(item.endpoint), template:templateOf(item.template)};
        this.feeds.set(id, makeFeed(config));
      }
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.feeds.clear();
        this.unreadable = true;
      }
    }
    this.loadObservations();
  }
  loadObservations() {
    if (!this.feeds.size) return;
    try {
      if (fs.statSync(this.observationFile).size > OBSERVATIONS_BYTES) return;
      const content = fs.readFileSync(this.observationFile, 'utf8');
      const store = JSON.parse(content);
      if (store.version !== 1 || !record(store.feeds) || Object.keys(store.feeds).length > MAX_FEEDS) return;
      for (const feed of this.feeds.values()) {
        if (!Object.hasOwn(store.feeds, feed.binding)) continue;
        try { feed.saved = savedObservations(siteObservations(store.feeds[feed.binding], this.now())); }
        catch { /* Discard only the invalid cached view. */ }
      }
      this.lastObservationWrite = content;
    } catch { /* A cache is optional. Live requests still run. */ }
  }
  saveObservations() {
    const rows = [...this.feeds.values()].filter(feed => feed.saved);
    if (!rows.length && this.lastObservationWrite === undefined) return;
    const data = {version:1, feeds:Object.fromEntries(rows.map(feed => [feed.binding,feed.saved]))};
    const serialized = JSON.stringify(data);
    if (serialized === this.lastObservationWrite || Buffer.byteLength(serialized) > OBSERVATIONS_BYTES) return;
    try {
      atomic(this.observationFile, data);
      this.lastObservationWrite = serialized;
    } catch { /* Retry on subsequent snapshots without interrupting live data. */ }
  }
  forgetObservations(feed) {
    feed.cache = null;
    if (feed.saved === null) return;
    feed.saved = null;
    this.saveObservations();
  }
  save(feeds) {
    if (this.unreadable) throw storageError();
    try { atomic(this.file, {version:1, feeds:feeds.map(feed => feed.config)}); }
    catch { throw storageError(); }
  }
  requireStorage() {
    try {
      if (!this.storage?.isEncryptionAvailable()) throw locked();
      if (this.platform === 'linux') {
        const backend = this.storage.getSelectedStorageBackend();
        if (!backend || ['basic_text','unknown'].includes(backend)) throw locked();
      }
    } catch { throw locked(); }
  }
  credential(config) {
    if (!config.sealed && !config.manual) return undefined;
    this.requireStorage();
    try {
      const secret = JSON.parse(this.storage.decryptString(Buffer.from(config.sealed, 'base64')));
      if (secret.id !== config.id || secret.endpoint !== config.endpoint || secret.manual !== config.manual ||
          !tokenValid(secret.token)) throw locked();
      return secret.token;
    } catch { throw locked(); }
  }
  clearPreview() {
    clearTimeout(this.previewTimer);
    this.selected = null;
  }
  async choose(paths) {
    if (this.closed) throw unavailable();
    if (this.unreadable) throw storageError();
    if (!Array.isArray(paths) || paths.length > 2) throw configError();
    if (!paths.length) return null;
    const selected = connection(await Promise.all(paths.map(readSelected)));
    if (this.closed) throw unavailable();
    this.clearPreview();
    this.selected = {...selected, until:this.now() + PREVIEW_MS};
    this.previewTimer = setTimeout(() => this.clearPreview(), PREVIEW_MS);
    this.previewTimer.unref();
    return {...selected.preview};
  }
  async connect(id, manual) {
    const selected = this.selected;
    if (this.closed || !selected || selected.preview.id !== id || this.now() >= selected.until) {
      throw new FeedError('连接预览已失效，请重新选择文件。');
    }
    if (typeof manual !== 'boolean' || (manual && !selected.preview.manual)) throw new FeedError('连接文件未授权人工验证。');
    const config = {...selected.preview, manual, template:selected.template, sealed:''};
    if (this.enrolling.has(config.endpoint) || [...this.feeds.values()].some(f => f.config.endpoint === config.endpoint)) {
      throw new FeedError('此网站接口已添加或正在连接。');
    }
    if (this.feeds.size + this.enrolling.size >= MAX_FEEDS) throw new FeedError('最多可添加 8 个网站接口。');
    if (selected.grant) this.requireStorage();
    // Consume the in-memory preview before the first await. The issuer also
    // enforces the grant's original expiry and single use across installations.
    this.clearPreview();
    const controller = new AbortController();
    this.enrolling.set(config.endpoint, controller);
    try {
      if (selected.grant) {
        const {value} = await exchange(config.endpoint, 'enroll', {
          agent:this.agent, body:{grant:selected.grant, scopes:scopesFor(manual)}, signal:controller.signal,
        });
        if (!tokenValid(value?.token) || manualScope(value.scopes) !== manual) throw invalidResponse();
        this.requireStorage();
        try {
          const secret = {id, manual, endpoint:config.endpoint, token:value.token};
          config.sealed = this.storage.encryptString(JSON.stringify(secret)).toString('base64');
          if (this.credential(config) !== value.token) throw locked();
        } catch { throw locked(); }
      }
      if (this.closed) throw unavailable();
      const feed = makeFeed(config);
      this.save([...this.feeds.values(), feed]);
      this.feeds.set(id, feed);
      return true;
    } finally { this.enrolling.delete(config.endpoint); }
  }
  remove(id) {
    const feed = this.feeds.get(id);
    if (!feed || this.closed) throw unavailable();
    this.save([...this.feeds.values()].filter(other => other !== feed));
    this.feeds.delete(id);
    feed.poll?.abort();
    feed.post?.abort();
    this.saveObservations();
    return true;
  }
  online(feed) {
    const age = this.now() - feed.refreshed;
    return !!feed.cache && !feed.error && age >= 0 && age <= interval(feed) + TIMEOUT_MS + 2000;
  }
  view() {
    return Array.from(this.feeds.values(), feed => {
      const {id, name, endpoint, manual} = feed.config;
      return {id, name, endpoint, manual, error:feed.error, manualOnline:this.online(feed) && feed.cache.manual};
    });
  }
  async refresh(feed) {
    const poll = new AbortController();
    feed.poll = poll;
    try {
      const etag = this.online(feed) ? feed.etag : undefined;
      const result = await exchange(feed.config.endpoint, 'snapshot', {
        agent:this.agent, token:this.credential(feed.config), signal:poll.signal, etag,
      });
      if (poll.signal.aborted) return;
      if (!result.notModified) {
        feed.cache = observations(result.value, feed.config, this.now());
        feed.etag = result.value.requests.some(r => r?.image_base64) ? undefined : result.etag;
        feed.saved = savedObservations(feed.cache.ops);
      }
      this.saveObservations();
      feed.error = '';
      feed.refreshed = this.now();
      feed.next = feed.refreshed + interval(feed);
    } catch (error) {
      if (poll.signal.aborted) return;
      feed.error = error instanceof FeedError ? error.message : invalidResponse().message;
      feed.etag = undefined;
      if (error?.code === 'server_ops_not_authorized') this.forgetObservations(feed);
      else if (feed.cache) feed.cache.requests = [];
      feed.next = this.now() + Math.max(interval(feed), 10000);
    } finally { if (feed.poll === poll) feed.poll = null; }
  }
  snapshot() {
    const servers = [], requests = [];
    const now = this.now();
    for (const feed of this.feeds.values()) {
      if (!feed.poll && !feed.post && (now >= feed.next || now < feed.refreshed)) void this.refresh(feed);
      const {id, name, template} = feed.config;
      const online = this.online(feed);
      const server = {id, name, online, allowed:true, site_ops:feed.cache?.ops ?? feed.saved ?? undefined, reasonLabels:template.reasons};
      if (template.fields !== undefined) server.detailFields = [...template.fields];
      servers.push(server);
      if (online && feed.config.manual) {
        requests.push(...feed.cache.requests.map(r => currentRequest(r, now / 1000)));
      }
    }
    return {servers, requests};
  }
  async action(action, payload) {
    if (action !== 'module_action' || payload?.module !== 'server-ops' || !['submit','refresh'].includes(payload.name)) {
      throw new FeedError('网站连接仅支持人工提交和刷新。', 'module_action');
    }
    const data = payload.data;
    const feed = this.feeds.get(data?.server);
    if (!feed || !this.online(feed) || !feed.cache.manual) throw unavailable();
    const row = feed.cache.requests.find(r => r.id === data.id && r.revision === data.revision);
    if (!row) throw new FeedError('人工验证请求已更新。', 'server_ops_revision');
    const current = currentRequest(row, this.now() / 1000);
    const submit = payload.name === 'submit';
    const editable = ['pending','shown','rejected'].includes(current.state);
    if (feed.post || current.failures >= 3 || (!editable && (submit || current.state !== 'expired'))) {
      throw new FeedError('该验证请求已过期或正在处理。', 'server_ops_handled');
    }
    const body = {action:submit ? 'answer' : 'refresh', id:current.id, revision:current.revision};
    if (submit) {
      if (!current.image_base64 || typeof data.answer !== 'string' || !data.answer.trim() ||
          data.answer.length > 128 || /[\x00-\x1f\x7f]/.test(data.answer)) throw new FeedError('验证图片或输入无效。', 'server_ops_answer');
      body.answer = data.answer;
    }
    // Cancel pre-mutation reads. Only a new snapshot may report verification or
    // a refresh outcome. An ambiguous POST is never submitted a second time here.
    const post = new AbortController();
    feed.post = post;
    feed.poll?.abort();
    feed.etag = undefined;
    try {
      const result = await exchange(feed.config.endpoint, 'action', {
        agent:this.agent, token:this.credential(feed.config), body, signal:post.signal,
      });
      if (post.signal.aborted) throw unavailable();
      if (result.value?.ok !== true) throw invalidResponse();
      row.state = submit ? 'submitted' : 'refreshed';
      delete row.image_base64;
      delete row.image_mime;
      return true;
    } catch (error) {
      if (error?.code === 'server_ops_not_authorized') this.forgetObservations(feed);
      feed.error = error instanceof FeedError ? error.message : invalidResponse().message;
      throw error instanceof FeedError ? error : invalidResponse();
    } finally {
      delete body.answer;
      feed.post = null;
      feed.next = 0;
    }
  }
  close() {
    this.closed = true;
    this.clearPreview();
    for (const controller of this.enrolling.values()) controller.abort();
    for (const feed of this.feeds.values()) {
      feed.poll?.abort();
      feed.post?.abort();
    }
    this.feeds.clear();
    this.agent.destroy();
  }
}
module.exports = {WebsiteFeeds};
