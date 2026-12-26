'use strict';
const net = require('node:net');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const MAX = 4 * 1024 * 1024;
// Only the main process has the IPC token. A successful console approval
// upgrades that exact connection. There is no second local listener.
function attachDesktop(socketPath,token,id,peer){
  if(!/^[a-f0-9]{32}$/.test(id)||!/^[a-f0-9]{64}$/.test(peer))return Promise.reject(Error('remote_expired'));
  return rpc(socketPath,token,'desktop_accept',{id,peer},true);
}
function rpc(socketPath, token, action, fields = {},upgrade=false) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    const payload = Buffer.from(JSON.stringify({ ...fields, action, token }));
    let data = Buffer.alloc(0), settled = false;
    function finish(error, value) { if (settled) return; settled = true; socket.destroy(); error ? reject(error) : resolve(value); }
    const timeout=action==='update_download'?1200000:action==='pair_code_connect'?140000:action==='clip_commit'?65000:16000;
    socket.setTimeout(timeout, () => finish(new Error('core_timeout')));
    socket.on('error', () => finish(new Error('core_unavailable')));
    socket.on('close', () => { if (!settled) finish(new Error('core_disconnected')); });
    socket.on('connect', () => { const head = Buffer.alloc(4); head.writeUInt32BE(payload.length); socket.write(Buffer.concat([head, payload])); });
    socket.on('data', function read(chunk) {
      data = Buffer.concat([data, chunk]);
      if (data.length > MAX + 4) return finish(new Error('response_limit'));
      if (data.length < 4) return;
      const n = data.readUInt32BE(0);
      if (!n || n > MAX) return finish(new Error('response_limit'));
      if (data.length < n + 4) return;
      try {
        const response = JSON.parse(data.subarray(4, n + 4).toString());
        if(upgrade&&action==='desktop_accept'&&response.ok&&response.result?.attached===true){
          settled=true;socket.pause();socket.removeListener('data',read);socket.setTimeout(0);
          if(data.length>4+n)socket.unshift(data.subarray(4+n));
          data=Buffer.alloc(0);resolve(socket);return;
        }
        response.ok&&!upgrade?finish(null,response.result):finish(new Error(response.error||'core_error'));
      }
      catch { finish(new Error('invalid_response')); }
    });
  });
}
function identity(safeStorage, directory) {
  const file = path.join(directory, 'identity.encrypted');
  const backend = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : 'os';
  const available = safeStorage.isEncryptionAvailable() && backend !== 'basic_text' && backend !== 'unknown';
  if (fs.existsSync(file)) {
    if (!available) throw new Error('key_store_unavailable');
    const key = Buffer.from(safeStorage.decryptString(fs.readFileSync(file)), 'hex');
    if (key.length !== 32) throw new Error('invalid_identity');
    return { key, persistent: true };
  }
  const key = crypto.randomBytes(32);
  if (available) { const temp=file+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';fs.writeFileSync(temp,safeStorage.encryptString(key.toString('hex')),{mode:0o600,flag:'wx'});fs.renameSync(temp,file); }
  return { key, persistent: available };
}
async function startCore({ directory, executable, name, safeStorage, loopback=false }) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const { key, persistent } = identity(safeStorage, directory);
  const token = crypto.randomBytes(32).toString('hex');
  const ipcPath = process.platform === 'win32' ? `\\\\.\\pipe\\notchshare-candidate-${crypto.randomUUID()}` : path.join(directory, `ipc-${crypto.randomBytes(5).toString('hex')}.sock`);
  const env = loopback ? {...process.env, NOTCH_TEST_MODE:'1', NOTCH_TEST_NEARBY_PORT:process.env.NOTCH_TEST_NEARBY_PORT||'disabled'} : process.env;
  // The explicit LAN harness uses temporary credentials and direct invitations only.
  // In test mode an absent nearby port disables discovery and permits direct addresses.
  if(loopback&&process.env.NOTCH_TEST_LAN==='1'&&process.env.NOTCH_EISLAND_TEST==='1'&&process.env.NOTCH_QA_HIDDEN==='1')delete env.NOTCH_TEST_NEARBY_PORT;
  const child = spawn(executable, ['--data-dir', directory, '--ipc-path', ipcPath, '--name', name], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child.stdin.on('error',()=>{});
  child.stdin.end(JSON.stringify({ key: [...key], ipc_token: token, ...(loopback&&{direct:true}) }) + '\n'); key.fill(0);
  // Errors are fixed identifiers. Never forward peer names, paths, or bootstrap data.
  child.stderr.on('data', () => {});
  let exited = false, startupError = false;
  child.on('error', () => { startupError = true; });
  child.on('exit', () => { exited = true; });
  child.stdout.on('data', () => {});
  for (let i = 0; i < 100; i++) {
    if (exited || startupError) throw new Error('core_start_failed');
    try { const status=await rpc(ipcPath, token, 'status'); return { child, persistent, attachDesktop:(id,peer)=>attachDesktop(ipcPath,token,id,peer), supportsDesktopWake:status.desktopWake===true, call: (action, fields) => rpc(ipcPath, token, action, fields) }; }
    catch { await new Promise(r => setTimeout(r, 100)); }
  }
  child.kill(); throw new Error('core_start_timeout');
}
module.exports = { rpc, identity, startCore, attachDesktop };
