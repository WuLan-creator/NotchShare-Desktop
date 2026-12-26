'use strict';
const http = require('node:http');
const https = require('node:https');
const {Resolver} = require('node:dns').promises;
const {isIP} = require('node:net');
const {publicAddress} = require('./public-site-probe.cjs');
const {parseConnection, parseSnapshot, isDemo, RESOURCE} = require('./monitor-contract.cjs');

const VERSION = '2025-11-25';
const MAX_BODY = 256 * 1024;
const JSON_TYPE = /^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i;
const ERRORS = new Set(['invalid_connection', 'invalid_snapshot', 'invalid_token', 'token_forbidden',
  'blocked_address', 'dns_failed', 'network', 'timeout', 'cancelled', 'auth', 'redirect', 'http_error',
  'too_large', 'invalid_response', 'unsupported_mcp', 'session_lost', 'session_cleanup']);
function fail(code) { throw Error(code); }
function transportError(err) { return ERRORS.has(err?.message) ? err.message : 'network'; }

function validateToken(connection, token) {
  if (isDemo(connection) && token !== '') fail('token_forbidden');
  if (typeof token !== 'string' || token.length > 4096 ||
      (token && !/^[A-Za-z0-9._~+/-]+=*$/.test(token))) fail('invalid_token');
  if (token && (connection.endpoint.includes(token) || connection.title?.includes(token))) fail('invalid_token');
}
// An authenticated publisher may accidentally return the Authorization header in a
// label, detail, etc. Never pass the supplied credential back through preview or view.
function checkEcho(snapshot, secret) {
  if (secret && [snapshot.title, snapshot.observed_at, ...snapshot.items.flatMap(Object.values)]
    .some(value => String(value).includes(secret))) fail('invalid_snapshot');
}
function allowedIP(address) {
  // Azure's virtual platform address is outside the IANA special-purpose prefixes.
  return address !== '168.63.129.16' && !address.includes('%') && publicAddress(address);
}

// Each operation resolves once, checks *all* A and AAAA records, then reuses only
// that set for every socket including MCP cleanup. No OS search suffix or re-lookup.
async function pin(hostname, signal) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (!allowedIP(host)) fail('blocked_address');
    return undefined; // Node connects to a literal without DNS.
  }
  const resolver = new Resolver({timeout: 2000, tries: 1});
  const cancel = () => resolver.cancel();
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, {once:true});
  try {
    async function family(n) {
      let answers;
      try { answers = await (n === 4 ? resolver.resolve4(host + '.') : resolver.resolve6(host + '.')); }
      catch (err) { if (err.code === 'ENODATA') return []; fail('dns_failed'); }
      if (answers.length > 64 || answers.some(a => isIP(a) !== n || !allowedIP(a))) fail('blocked_address');
      return answers.map(address => ({address, family:n}));
    }
    const answers = (await Promise.all([family(4), family(6)])).flat();
    if (!answers.length) fail('dns_failed');
    return (requested, options, callback) => {
      if (requested !== host) return callback(Error('blocked_address'));
      const usable = answers.filter(a => !options.family || a.family === options.family);
      if (!usable.length) return callback(Error('dns_failed'));
      if (options.all) callback(null, usable);
      else callback(null, usable[0].address, usable[0].family);
    };
  } finally {
    signal.removeEventListener('abort', cancel);
    resolver.cancel();
  }
}

function readJSON(bytes, code) {
  try { return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes)); }
  catch { fail(code); }
}

function exchange(ctx, {method, message, session, phase, signal, sessionHeader}) {
  const {client, agent, url, token, lookup, mcp} = ctx;
  signal.throwIfAborted();
  const body = message && JSON.stringify(message);
  const headers = {Accept:mcp ? 'application/json, text/event-stream' : 'application/json',
    'Accept-Encoding':'identity'};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  if (mcp && phase !== 'init') headers['MCP-Protocol-Version'] = VERSION;
  if (session) headers['MCP-Session-Id'] = session;
  return new Promise((resolve, reject) => {
    const req = client.request(url, {agent, method, headers, signal, lookup, autoSelectFamily:true,
      rejectUnauthorized:true, minVersion:'TLSv1.2', maxHeaderSize:16 * 1024, insecureHTTPParser:false}, res => {
      const stop = code => { reject(Error(code)); res.destroy(); };
      const status = res.statusCode;
      res.on('error', reject);
      res.on('aborted', () => reject(Error('network')));
      if (status >= 300 && status < 400) return stop('redirect');
      if (phase === 'dispose' && ([404,405].includes(status) || (status >= 200 && status < 300))) {
        resolve(); res.destroy(); return;
      }
      if ([401,403,407].includes(status)) return stop('auth');
      if (session && status === 404) return stop('session_lost');
      if (status !== (phase === 'notify' ? 202 : 200)) return stop('http_error');
      if (phase === 'init') {
        const ids = res.headersDistinct['mcp-session-id'];
        if (ids && (ids.length !== 1 || !/^[!-~]{1,1024}$/.test(ids[0]))) return stop('invalid_response');
        if (ids) sessionHeader(ids[0]);
      }
      if (phase !== 'notify' && !JSON_TYPE.test(res.headers['content-type'] || '')) {
        return stop(mcp && /^text\/event-stream\b/i.test(res.headers['content-type']) ? 'unsupported_mcp' : 'invalid_response');
      }
      if (res.headers['content-encoding'] && res.headers['content-encoding'].toLowerCase() !== 'identity') {
        return stop('invalid_response');
      }
      const limit = phase === 'notify' ? 0 : MAX_BODY;
      if (Number(res.headers['content-length']) > limit) return stop('too_large');
      let size = 0;
      const chunks = [];
      res.on('data', chunk => {
        size += chunk.length;
        if (size > limit) return stop('too_large');
        chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          if (!res.complete) fail('network');
          resolve(phase === 'notify' ? undefined : readJSON(Buffer.concat(chunks, size), mcp ? 'invalid_response' : 'invalid_snapshot'));
        } catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.on('upgrade', (_res, socket) => { socket.destroy(); reject(Error('invalid_response')); });
    req.end(body);
  });
}

function rpcResult(reply, id) {
  if (!reply || reply.jsonrpc !== '2.0' || reply.id !== id || 'method' in reply || 'error' in reply ||
      !reply.result || typeof reply.result !== 'object' || Array.isArray(reply.result)) fail('invalid_response');
  return reply.result;
}
async function readSession(ctx, work, deadline) {
  let session, priorError;
  const post = (phase, message) => exchange(ctx, {method:'POST', phase, message, session, signal:work,
    sessionHeader:id => { session = id; }});
  try {
    const init = rpcResult(await post('init', {jsonrpc:'2.0', id:1, method:'initialize',
      params:{protocolVersion:VERSION, capabilities:{}, clientInfo:{name:'NotchShare', version:'1'}}}), 1);
    if (init.protocolVersion !== VERSION || !init.capabilities?.resources ||
        typeof init.capabilities.resources !== 'object' || Array.isArray(init.capabilities.resources)) fail('unsupported_mcp');
    if (typeof init.serverInfo?.name !== 'string' || typeof init.serverInfo.version !== 'string') fail('invalid_response');
    await post('notify', {jsonrpc:'2.0', method:'notifications/initialized'});
    const result = rpcResult(await post('read', {jsonrpc:'2.0', id:2, method:'resources/read', params:{uri:RESOURCE}}), 2);
    const contents = result.contents;
    if (!Array.isArray(contents) || contents.length !== 1 || contents[0]?.uri !== RESOURCE ||
        typeof contents[0].text !== 'string' || Object.hasOwn(contents[0], 'blob') ||
        (contents[0].mimeType !== undefined && (typeof contents[0].mimeType !== 'string' ||
          !JSON_TYPE.test(contents[0].mimeType)))) fail('invalid_response');
    let doc;
    try { doc = JSON.parse(contents[0].text); } catch { fail('invalid_snapshot'); }
    const snapshot = parseSnapshot(doc);
    checkEcho(snapshot, session);
    return snapshot;
  } catch (err) {
    priorError = err;
    throw err;
  } finally {
    if (session && !deadline.aborted) {
      try { await exchange(ctx, {method:'DELETE', phase:'dispose', session, signal:deadline}); }
      catch { if (!priorError) fail('session_cleanup'); }
    }
  }
}

// This entry point has no resolver, URL, TLS, proxy or header overrides from the caller.
async function readSnapshot(input, token = '', cancel = new AbortController().signal) {
  const connection = parseConnection(input);
  validateToken(connection, token);
  const demo = isDemo(connection);
  const mcp = connection.transport === 'mcp';
  const deadline = AbortSignal.timeout(5000);
  // Reserve time for best-effort session disposal even if reading is cancelled.
  const work = AbortSignal.any([cancel, deadline, ...(mcp ? [AbortSignal.timeout(4500)] : [])]);
  const url = new URL(connection.endpoint);
  const client = demo ? http : https;
  const agent = new client.Agent({keepAlive:false, maxCachedSessions:0, proxyEnv:{}});
  try {
    work.throwIfAborted();
    // DNS work is cancellable. Its immutable answer set also serves cleanup sockets.
    const lookup = demo ? undefined : await pin(url.hostname, work);
    const ctx = {client, agent, url, token, lookup, mcp};
    let snapshot;
    if (mcp) {
      try { snapshot = await readSession(ctx, work, deadline); }
      catch (err) {
        if (err.message !== 'session_lost') throw err;
        snapshot = await readSession(ctx, work, deadline); // One fresh session, same budget.
      }
    } else {
      snapshot = parseSnapshot(await exchange(ctx, {method:'GET', phase:'json', signal:work}));
    }
    checkEcho(snapshot, token);
    cancel.throwIfAborted();
    deadline.throwIfAborted();
    return snapshot;
  } catch (err) {
    fail(cancel.aborted ? 'cancelled' : deadline.aborted || work.aborted ? 'timeout' : transportError(err));
  } finally { agent.destroy(); }
}

module.exports = {readSnapshot, validateToken, checkEcho, transportError, pin};
