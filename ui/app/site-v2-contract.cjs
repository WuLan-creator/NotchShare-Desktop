'use strict';

const SCHEMA = 'notchshare.site.v2';
const STATUS_STATES = new Set(['ok', 'warning', 'error', 'unknown']);
const CLOSED_TASK_STATES = ['accepted', 'rejected', 'expired', 'handled_elsewhere'];
const TASK_STATES = new Set(['pending', ...CLOSED_TASK_STATES]);
const RECEIPT_STATES = new Set(['refreshed', ...CLOSED_TASK_STATES]);
const MAX_ROWS = 64;
const MAX_TTL_SECONDS = 3600;
const CLOCK_SKEW_MS = 30_000;
const MAX_ANSWER_LENGTH = 128;
const MAX_IMAGE_BYTES = 256 * 1024;
const MAX_IMAGE_EDGE = 4096;
const MAX_IMAGE_PIXELS = 4_194_304;
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

const record = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(value) &&
  value !== 'prototype' && !Object.hasOwn(Object.prototype, value);
const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const revision = value => Number.isSafeInteger(value) && value >= 0;
const text = (value, limit) => typeof value === 'string' && value.length <= limit &&
  value.trim().length > 0 && !/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/u.test(value);

function dateTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19) ? time : NaN;
}

// Apply the same base64, header and pixel checks as module-host's verification image validator.
function safeImage(raw) {
  if (!record(raw)) return null;
  const {mime, data} = raw;
  if (!['image/png', 'image/jpeg'].includes(mime) || typeof data !== 'string' || !data.length ||
      data.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3) || data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > MAX_IMAGE_BYTES || bytes.toString('base64') !== data) return null;

  let width = 0, height = 0;
  if (mime === 'image/png') {
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) ||
        bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else {
    if (bytes[0] !== 255 || bytes[1] !== 216) return null;
    for (let i = 2; i + 4 <= bytes.length;) {
      const marker = bytes[i + 1];
      if (bytes[i] !== 255 || marker === 217 || marker === 218) break;
      const length = bytes.readUInt16BE(i + 2);
      if (length < 2 || i + 2 + length > bytes.length) break;
      if ([192, 193, 194].includes(marker) && length >= 7) {
        height = bytes.readUInt16BE(i + 5);
        width = bytes.readUInt16BE(i + 7);
        break;
      }
      i += length + 2;
    }
  }
  if (!width || !height || width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE || width * height > MAX_IMAGE_PIXELS) return null;
  return {mime, data};
}

const badSnapshot = () => { throw new Error('invalid_snapshot'); };
const badAction = () => { throw new Error('invalid_action'); };
const localPath = value => typeof value === 'string' && value.length <= 300 &&
  /^\/(?!\/)[A-Za-z0-9_./~-]+$/.test(value) && !value.split('/').some(segment => segment === '.' || segment === '..');

function statusRow(raw) {
  if (!record(raw) || !validId(raw.id) || !text(raw.name, 128) || !STATUS_STATES.has(raw.state)) badSnapshot();
  const row = {id: raw.id, name: raw.name, state: raw.state};
  if (Object.hasOwn(raw, 'reason')) {
    if (!text(raw.reason, 512)) badSnapshot();
    row.reason = raw.reason;
  }
  if (Object.hasOwn(raw, 'since')) {
    if (!Number.isFinite(dateTime(raw.since))) badSnapshot();
    row.since = raw.since;
  }
  if (localPath(raw.action_path)) row.action_path = raw.action_path;
  if (Object.hasOwn(raw,'attention')) {
    if (!['detail','healthy','action','failure','critical'].includes(raw.attention)) badSnapshot();
    row.attention = raw.attention;
    for (const key of ['incident_id','group_id']) if (Object.hasOwn(raw,key)) {
      if(!validId(raw[key])) badSnapshot();
      row[key]=raw[key];
    }
    for (const key of ['last_success_at','next_expected_at']) if (Number.isFinite(dateTime(raw[key]))) row[key]=raw[key];
    if (Number.isSafeInteger(raw.checks) && raw.checks>0 && raw.checks<=99999) row.checks=raw.checks;
  }
  return row;
}

function approvalOption(raw, fail) {
  if (!record(raw) || !validId(raw.id) || !text(raw.label, 128)) fail();
  const option = {id: raw.id, label: raw.label};
  if (['primary', 'danger'].includes(raw.style)) option.style = raw.style;
  if (Object.hasOwn(raw, 'confirm')) {
    if (typeof raw.confirm !== 'boolean') fail();
    option.confirm = raw.confirm;
  }
  return option;
}

function taskRow(raw, fail) {
  if (!record(raw) || !validId(raw.id) || !revision(raw.revision) || !text(raw.title, 128) ||
      !Number.isFinite(dateTime(raw.expires_at)) || !['approval', 'captcha', 'text'].includes(raw.kind)) fail();
  const task = {id: raw.id, revision: raw.revision, kind: raw.kind, title: raw.title, expires_at: raw.expires_at};
  if (Object.hasOwn(raw, 'body')) {
    if (!text(raw.body, 512)) fail();
    task.body = raw.body;
  }
  if (Object.hasOwn(raw, 'state')) {
    if (!TASK_STATES.has(raw.state)) fail();
    task.state = raw.state;
  }

  if (raw.kind === 'approval') {
    if (!Array.isArray(raw.options) || raw.options.length < 2 || raw.options.length > 3) fail();
    task.options = Array.from(raw.options, option => approvalOption(option, fail));
    if (new Set(task.options.map(option => option.id)).size !== task.options.length) fail();
  } else {
    const input = raw.input;
    if (!record(input) || !Number.isSafeInteger(input.max_length) || input.max_length < 1 || input.max_length > MAX_ANSWER_LENGTH) fail();
    task.input = {max_length: input.max_length};
    if (raw.kind === 'captcha') {
      if (raw.needs_image === true) {
        if (raw.refreshable !== true || raw.image !== undefined) fail();
        task.needs_image = true;
      } else {
        task.image = safeImage(raw.image);
        if (!task.image) fail();
      }
      if (Object.hasOwn(raw, 'refreshable')) {
        if (typeof raw.refreshable !== 'boolean') fail();
        task.refreshable = raw.refreshable;
      }
    }
  }
  return task;
}

function receiptRow(raw) {
  if (!record(raw) || !uuid(raw.request_id) || !validId(raw.task_id) || !revision(raw.revision) ||
      !RECEIPT_STATES.has(raw.state)) badSnapshot();
  return {request_id: raw.request_id, task_id: raw.task_id, revision: raw.revision, state: raw.state};
}

function rows(values, parse, key = row => row.id) {
  if (!Array.isArray(values) || values.length > MAX_ROWS) badSnapshot();
  const result = Array.from(values, parse);
  if (new Set(result.map(key)).size !== result.length) badSnapshot();
  return result;
}

function snapshot(json, {canAct = false, now = Date.now()} = {}) {
  if (!record(json) || json.schema !== SCHEMA || !record(json.site) || !text(json.site.name, 128) ||
      !Number.isSafeInteger(json.ttl_seconds) || json.ttl_seconds < 1 || json.ttl_seconds > MAX_TTL_SECONDS ||
      !Number.isFinite(now)) badSnapshot();
  const observedAt = dateTime(json.observed_at);
  if (!Number.isFinite(observedAt) || observedAt > now + CLOCK_SKEW_MS) badSnapshot();
  const result = {
    schema: SCHEMA,
    site: {name: json.site.name},
    observed_at: json.observed_at,
    ttl_seconds: json.ttl_seconds,
    status: rows(json.status, statusRow),
    tasks: [],
    receipts: [],
  };
  if (canAct === true) {
    if (json.tasks !== undefined) result.tasks = rows(json.tasks, task => {
      if (task?.needs_image) badSnapshot();
      return taskRow(task, badSnapshot);
    });
    if (json.captcha_recovery !== undefined) {
      const recovery = rows(json.captcha_recovery, task => {
        if (task?.kind !== 'captcha' || task.needs_image !== true) badSnapshot();
        return taskRow(task, badSnapshot);
      });
      const present = new Set(result.tasks.map(task => task.id));
      result.tasks.push(...recovery.filter(task => !present.has(task.id)).slice(0, MAX_ROWS - result.tasks.length));
    }
    if (json.receipts !== undefined) result.receipts = rows(json.receipts, receiptRow, row => row.request_id.toLowerCase());
  }
  return result;
}

// The controller supplies the current displayed task and handles option confirmation.
function action(task, input, requestId, now = Date.now()) {
  if (!record(input) || Object.keys(input).length !== 1 || !uuid(requestId) || !Number.isFinite(now)) badAction();
  const current = taskRow(task, badAction);
  if ((current.state !== undefined && current.state !== 'pending') || Date.parse(current.expires_at) <= now) badAction();
  const body = {task_id: current.id, revision: current.revision, request_id: requestId};

  if (current.kind === 'approval' && Object.hasOwn(input, 'option') && current.options.some(option => option.id === input.option)) {
    return {...body, option: input.option};
  }
  if (current.kind !== 'approval' && !current.needs_image && Object.hasOwn(input, 'answer') && text(input.answer, current.input.max_length)) {
    return {...body, answer: input.answer};
  }
  if (current.kind === 'captcha' && current.refreshable && Object.hasOwn(input, 'refresh') && input.refresh === true) {
    return {...body, refresh: true};
  }
  return badAction();
}

function validScopes(scopes) {
  return Array.isArray(scopes) && (scopes.length === 1 || scopes.length === 2) && scopes.includes('status') &&
    (scopes.length === 1 || scopes.includes('tasks'));
}

function grant(json, requestedScopes) {
  if (!record(json) || typeof json.token !== 'string' || json.token.length > 4096 ||
      !/^[A-Za-z0-9._~+/-]+=*$/.test(json.token) || !validScopes(requestedScopes) || !validScopes(json.scopes) ||
      json.scopes.some(scope => !requestedScopes.includes(scope))) throw new Error('invalid_grant');
  return {token: json.token, scopes: [...json.scopes]};
}

module.exports = {snapshot, action, grant};
