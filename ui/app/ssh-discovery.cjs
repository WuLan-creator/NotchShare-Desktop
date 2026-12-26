'use strict';
const net = require('node:net');

const HOST_KEYS = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'rsa-sha2-512', 'rsa-sha2-256'];
const MAX_KEY_BYTES = 3072; // parseHostKey accepts at most 4096 base64 characters.
const MAX_HANDSHAKE_BYTES = 192 * 1024;
const ignoreLateError = () => {};
const invalidKey = () => { throw Error('ssh_unreachable'); };

function failureCode(err) {
  switch (err?.code) {
    case 'ECONNREFUSED': return 'ssh_refused';
    case 'ENOTFOUND':
    case 'EAI_AGAIN': return 'ssh_dns';
    case 'ETIMEDOUT': return 'ssh_timeout';
    case 3: return 'ssh_negotiation'; // SSH_DISCONNECT_KEY_EXCHANGE_FAILED from the peer
  }
  switch (err?.level) {
    case 'handshake': return 'ssh_negotiation'; // Local ssh2 handshake failure
    case 'client-dns': return 'ssh_dns';
    case 'client-timeout': return 'ssh_timeout';
    default: return 'ssh_unreachable';
  }
}

// RSA-SHA2 names describe the signature. Its public key blob still says ssh-rsa.
function knownHostsRow(label, blob) {
  if (!Buffer.isBuffer(blob) || blob.length < 24 || blob.length > MAX_KEY_BYTES) invalidKey();
  let offset = 0;
  function field() {
    if (blob.length - offset < 4) invalidKey();
    const n = blob.readUInt32BE(offset);
    offset += 4;
    if (!n || n > blob.length - offset) invalidKey();
    const bytes = blob.subarray(offset, offset + n);
    offset += n;
    return bytes;
  }
  const type = field().toString('latin1');
  if (type === 'ssh-ed25519') {
    if (field().length !== 32) invalidKey();
  } else if (type === 'ecdsa-sha2-nistp256') {
    if (field().toString('latin1') !== 'nistp256') invalidKey();
    const point = field();
    if (!(point.length === 65 && point[0] === 4)
        && !(point.length === 33 && (point[0] === 2 || point[0] === 3))) invalidKey();
  } else if (type === 'ssh-rsa') {
    for (const n of [field(), field()]) {
      // RSA exponent and modulus are positive, minimally encoded SSH mpints.
      if (n[0] >= 128 || (n[0] === 0 && (n.length === 1 || n[1] < 128))) invalidKey();
    }
  } else invalidKey();
  if (offset !== blob.length) invalidKey();
  return `${label} ${type} ${blob.toString('base64')}`;
}

// Called only after the caller validates the address and selects this fallback.
async function probeHostKey(address, signal) {
  const {host, port} = address || {};
  if (typeof host !== 'string' || !host || host.length > 253 || host.includes('%')
      || (!net.isIP(host) && !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))
      || !Number.isInteger(port) || port < 1 || port > 65535) throw Error('ssh_address');
  if (signal?.aborted) throw Error('ssh_missing');
  let client;
  try {
    const {Client} = require('../vendor/ssh-hostkey/ssh2-probe.cjs');
    client = new Client();
  } catch { throw Error('ssh_unavailable'); }
  const label = port === 22 ? host : `[${host}]:${port}`;
  const socket = new net.Socket();
  return new Promise((resolve, reject) => {
    let done = false, bytes = 0;
    const timer = setTimeout(() => finish('ssh_timeout'), 5000);
    const abort = () => finish('ssh_missing');
    const failed = err => finish(failureCode(err));
    function count(chunk) {
      bytes += chunk.length;
      if (bytes > MAX_HANDSHAKE_BYTES) finish('ssh_output');
    }
    function finish(code, row) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      socket.off('connect', connected).off('data', count);
      client.off('ready', failed);
      for (const io of [socket, client]) {
        io.off('end', failed).off('close', failed).off('error', failed);
        io.on('error', ignoreLateError); // ssh2 can report the intentional rejection after return.
      }
      // Let the synchronous verifier return false before tearing down its protocol stack.
      queueMicrotask(() => {
        try { client.destroy(); } catch { code ||= 'ssh_unreachable'; }
        try { socket.destroy(); } catch { code ||= 'ssh_unreachable'; }
        if (code) reject(Error(code));
        else resolve(row);
      });
    }
    function connected() {
      if (done) return;
      try {
        client.connect({
          host, port, sock: socket, username: 'hostkey-probe', authHandler: [],
          readyTimeout: 0, algorithms: {serverHostKey: [...HOST_KEYS]},
          hostVerifier(blob) {
            if (!done) {
              try { finish(null, knownHostsRow(label, blob)); } catch { failed(); }
            }
            return false;
          },
        });
      } catch (err) { failed(err); }
    }
    for (const io of [client, socket]) io.on('error', failed).once('end', failed).once('close', failed);
    client.once('ready', failed);
    socket.once('connect', connected).on('data', count);
    signal?.addEventListener('abort', abort, {once:true});
    if (signal?.aborted) return abort();
    try { socket.connect({host, port}); } catch (err) { failed(err); }
  });
}

module.exports = {probeHostKey};
