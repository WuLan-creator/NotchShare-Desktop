'use strict';
const http = require('node:http');
const https = require('node:https');
const {pin} = require('./monitor-transport.cjs');
const MAX_BYTES = 2 * 1024 * 1024;

function endpoint(value, localDemo = false) {
  if (typeof value !== 'string' || value.length > 1024 ||
      !/^https?:\/\/[^/]+\/(?:[^?#\\]*\/)?$/i.test(value) ||
      /[\s\\?#@]|%(?:00|2e|2f|5c)|\/\.{1,2}(?:\/|$)/i.test(value)) throw Error('invalid_endpoint');
  let url;
  try { url = new URL(value); } catch { throw Error('invalid_endpoint'); }
  if (url.protocol === 'https:' && url.pathname.endsWith('/notchshare/v2/')) return url.href;
  if (localDemo && url.protocol === 'http:' && url.hostname === '127.0.0.1' &&
      url.port && url.pathname === '/notchshare/v2/') return url.href;
  throw Error('invalid_endpoint');
}

const etag = value => typeof value === 'string' && /^(?:W\/)?"[\x21\x23-\x7e]{1,180}"$/.test(value);

async function exchange(base, route, {token, body, tag, signal, localDemo} = {}) {
  const root = new URL(endpoint(base, localDemo));
  if (!['enroll','snapshot','action'].includes(route)) throw Error('invalid_route');
  const deadline = AbortSignal.timeout(5500);
  const cancel = signal ? AbortSignal.any([deadline, signal]) : deadline;
  const client = root.protocol === 'http:' ? http : https;
  const agent = new client.Agent({keepAlive:false, maxCachedSessions:0, proxyEnv:{}});
  try {
    const lookup = client === http ? undefined : await pin(root.hostname, cancel);
    const headers = {Accept:'application/json', 'Accept-Encoding':'identity'};
    if (token) {
      if (typeof token !== 'string' || token.length > 4096 || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('invalid_token');
      headers.Authorization = 'Bearer ' + token;
    }
    if (route === 'snapshot' && etag(tag)) headers['If-None-Match'] = tag;
    const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    if (bytes) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = bytes.length;
    }
    return await new Promise((resolve,reject) => {
      const req = client.request(new URL(route,root), {
        method:route==='snapshot'?'GET':'POST', headers, agent, lookup, signal:cancel,
        rejectUnauthorized:true, minVersion:'TLSv1.2', maxHeaderSize:16384
      }, res => {
        const status = res.statusCode;
        const fail = code => {reject(Error(code));res.destroy();};
        res.on('error',()=>reject(Error('network')));
        res.on('aborted',()=>reject(Error('network')));
        if (status === 304 && route === 'snapshot' && headers['If-None-Match']) {
          // Only the cached representation requested by this token is reusable.
          if (res.headers.etag !== undefined && res.headers.etag !== tag) return fail('invalid_response');
          resolve({status}); res.destroy(); return;
        }
        if (status >= 300 && status < 400) return fail('redirect');
        if ([401,403,409,410].includes(status)) {resolve({status});res.destroy();return;}
        if (status !== (route==='action'?202:200)) return fail('http_error');
        if (!/^application\/json\b/i.test(res.headers['content-type'] || '') ||
            (res.headers['content-encoding'] || 'identity').toLowerCase()!=='identity') return fail('invalid_response');
        if (Number(res.headers['content-length']) > MAX_BYTES) return fail('too_large');
        let size = 0;
        const chunks = [];
        res.on('data',chunk=>{
          size += chunk.length;
          if (size > MAX_BYTES) return fail('too_large');
          chunks.push(chunk);
        });
        res.on('end',()=>{
          try {
            if (!res.complete) return fail('network');
            const data = JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
            resolve({status,data,tag:etag(res.headers.etag)?res.headers.etag:undefined});
          } catch { fail('invalid_response'); }
        });
      });
      req.on('error',()=>reject(Error(cancel.aborted?'cancelled':'network')));
      req.on('upgrade',(_res,socket)=>{socket.destroy();reject(Error('invalid_response'));});
      req.end(bytes);
    });
  } finally { agent.destroy(); }
}

module.exports = {endpoint, exchange};
