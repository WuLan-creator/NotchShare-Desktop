'use strict';
// Run after cargo build -p notch-net --bin notchd. Uses real local cores, QUIC and multicast.
const nativeTest = require('node:test');
// Real multicast traffic belongs on a disposable runner. Never start a new
// target/debug listener on a user's Windows or Mac desktop by default.
const hosted = process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT !== 'self-hosted';
const desktop = process.platform === 'win32' || process.platform === 'darwin';
const test = desktop && !hosted && process.env.NOTCH_ISOLATED_NETWORK_TEST !== '1'
  ? (name, run) => nativeTest(name, {skip:'Use a hosted CI runner or an isolated network test machine'}, run)
  : nativeTest;
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const dgram = require('node:dgram');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { rpc } = require('../ui/app/core-client.cjs');

const win = process.platform === 'win32';
const executable = path.resolve(__dirname, '../target/debug', win ? 'notchd.exe' : 'notchd');

async function until(read, label, timeout = 18000) {
  const end = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(100);
  } while (Date.now() < end);
  throw Error(label);
}

async function start(directory, name, port, key = randomBytes(32)) {
  const pipe = win ? '\\\\.\\pipe\\notchshare-candidate-' + randomUUID() : path.join(directory, randomUUID() + '.sock');
  const token = randomBytes(32).toString('hex');
  const child = spawn(executable, ['--name', name, '--ipc-path', pipe, '--data-dir', directory], {
    windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'],
    env: { ...process.env, NOTCH_TEST_MODE: '1', NOTCH_TEST_NEARBY_PORT: String(port) },
  });
  const closed = once(child, 'exit');
  const call = (action, fields) => rpc(pipe, token, action, fields);
  const lease = setInterval(() => call('status').catch(() => {}), 5000);
  lease.unref();
  const stop = async () => { clearInterval(lease); child.kill(); await closed; };
  child.stdin.end(JSON.stringify({ key: [...key], ipc_token: token, direct: true }) + '\n');
  try {
    const status = await until(() => call('status').catch(() => null), 'core startup');
    return { id: status.id, call, status: () => call('status'), stop, key };
  } catch (e) { await stop(); throw e; }
}

// Optional browser leg uses the actual native tab and translation file with the isolated core's IPC.
async function devicePage(t, device, channel) {
  const ui = path.resolve(__dirname, '../ui/eisland');
  const { chromium } = require(require.resolve('playwright', { paths: [ui] }));
  const browser = await chromium.launch({ channel });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route(/^https?:/, route => route.abort());
  await page.exposeFunction('coreAction', async (action, fields) => {
    assert.ok(['status', 'pair_nearby', 'confirm_pair'].includes(action));
    return { ok: true, result: await device.call(action, fields) };
  });
  const entry = `
    import { createRoot } from 'react-dom/client';
    import i18n from 'i18next';
    import { initReactI18next } from 'react-i18next';
    import words from './i18n/zh-CN.json';
    import { NotchShareTab } from './src/renderer/components/states/maxExpand/components/notchShare/NotchShareTab';
    window.notchCandidate = {
      ready: async () => ({ok:true,result:true}), action:window.coreAction, inputFocus:async () => {},
      onUpdate: cb => {const timer=setInterval(async () => cb((await window.coreAction('status')).result), 200); return () => clearInterval(timer);}
    };
    i18n.use(initReactI18next).init({lng:'zh',resources:{zh:{translation:words}}}).then(() => {
      createRoot(document.body.appendChild(document.createElement('main'))).render(<NotchShareTab focused />);
    });
  `;
  const bundle = require('esbuild').buildSync({
    stdin: { contents: entry, resolveDir: ui, loader: 'tsx' }, bundle: true, write: false,
    jsx: 'automatic', loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' },
    alias: { '@notchshare': path.resolve(ui, '../island'), react: path.join(ui, 'node_modules/react') },
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  return page;
}

async function compare(a, b, accept, page) {
  const alreadyTrustedByB = (await b.status()).peers.some(p => p.id === a.id);
  const [left, right] = await Promise.all([[a, b], [b, a]].map(([local, other]) =>
    until(async () => (await local.status()).pairs.find(p => p.peer === other.id), 'comparison missing')));
  assert.match(left.code, /^\d{6}$/);
  assert.ok(right.code === left.code, 'the two TLS-derived codes must match');
  if (page) {
    await page.locator('output.code').waitFor();
    assert.ok(await page.locator('output.code').textContent() === left.code);
    await page.getByRole('button', { name: '一致', exact: true }).click();
  } else {
    await a.call('confirm_pair', { id: left.id, accept: true });
  }
  assert.ok(!(await a.status()).peers.some(p => p.id === b.id));
  assert.equal((await b.status()).peers.some(p => p.id === a.id), alreadyTrustedByB);
  await b.call('confirm_pair', { id: right.id, accept });
  await until(async () => !(await a.status()).pairs.length && !(await b.status()).pairs.length, 'comparison did not finish');
  for (const [local, other] of [[a, b], [b, a]]) {
    assert.equal((await local.status()).peers.some(p => p.id === other.id), accept);
  }
}

async function isolatedDevices(t) {
  await fs.access(executable);
  const reservation = dgram.createSocket('udp4');
  reservation.bind(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  reservation.close();
  await once(reservation, 'close');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'notch-nearby-'));
  const devices = [];
  t.after(async () => {
    await Promise.all(devices.map(d => d.stop()));
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const boot = async (name, key) => {
    const device = await start(path.join(dir, name), name, port, key);
    devices.push(device);
    return device;
  };
  return { boot, dir };
}

test('trusted computers recover a direct link when both endpoints restart together', async t => {
  const { boot } = await isolatedDevices(t);
  const [a,b] = await Promise.all([boot('one'),boot('two')]);
  await a.call('join', { ticket: (await b.call('invite')).ticket });
  await compare(a,b,true);
  await Promise.all([a.stop(),b.stop()]);
  const [left,right] = await Promise.all([boot('one',a.key), boot('two',b.key)]);
  for (const [local, peer] of [[left,right],[right,left]]) {
    await until(async () => {
      const state = await local.status();
      assert.equal(state.pairs.length, 0);
      assert.equal(state.peers.length, 1);
      return state.peers.some(p => p.id === peer.id && p.online && p.path === 'direct');
    }, 'direct route was stale after both ports changed', 26000);
  }
});

test('numeric enrollment uses isolated discovery, single-use grants and durable mutual trust', async t => {
  const { boot, dir } = await isolatedDevices(t);
  const [a, b, c] = await Promise.all(['first','target','other'].map(name => boot(name)));
  await until(async () => (await Promise.all([a,b,c].map(d => d.status())))
    .every(s => s.nearbyDevices.length === 2), 'numeric discovery');
  const view = await b.call('pair_code_view');
  assert.ok(/^\d{9}$/.test(view.id) && !('expires' in view) && !('code' in view));
  const enter = (d, code) => d.call('pair_code_connect', {device_id:view.id, code});
  await assert.rejects(enter(a, '12'), /pair_code_invalid/);
  await assert.rejects(enter(b, '000000'), /pair_code_self/);
  await assert.rejects(enter(a, '000000'), /pair_code_expired/);
  const grant = await b.call('pair_code_reveal');
  assert.ok(grant.id === view.id && /^\d{6}$/.test(grant.code));
  assert.ok(grant.expires > Date.now()/1000 && grant.expires <= Date.now()/1000 + 120);
  assert.ok((await b.call('pair_code_reveal')).code === grant.code);
  assert.ok(!('code' in await b.call('pair_code_view')));
  for (const d of [a,b,c]) assert.ok(!JSON.stringify(await d.status()).includes(JSON.stringify(grant.code)));
  // Force an atomic rename failure at the target. Neither side should trust the other.
  const statePath = path.join(dir,'target','state.json');
  await fs.mkdir(statePath);
  await assert.rejects(enter(a,grant.code), /pair_code_storage/);
  await fs.rmdir(statePath);
  assert.equal((await a.status()).peers.length,0);
  assert.equal((await b.status()).peers.length,0);
  assert.ok((await b.call('pair_code_reveal')).code === grant.code);
  const result = await enter(a,grant.code);
  assert.ok(result.ok && result.peer === b.id);
  assert.ok(!('expires' in await b.call('pair_code_view')));
  await assert.rejects(enter(c,grant.code), /pair_code_expired/);
  for (const [self,peer,folder] of [[a,b,'first'],[b,a,'target']]) {
    const state = await self.status();
    assert.equal(state.pairs.length,0);
    assert.ok(state.peers.length === 1 && state.peers[0].id === peer.id);
    const disk = JSON.parse(await fs.readFile(path.join(dir,folder,'state.json'),'utf8'));
    assert.ok(disk.peers[peer.id]?.addr.id === peer.id);
    assert.ok(!JSON.stringify(disk).includes(JSON.stringify(grant.code)));
  }
  await b.stop();
  const restarted = await boot('target',b.key);
  const after = await restarted.call('pair_code_view');
  assert.ok(after.id === view.id && !('expires' in after) && !('code' in after));
  await until(async () => (await restarted.status()).peers.some(p => p.id === a.id && p.online), 'numeric reconnect');
});

test('numeric guess limit follows the target across three independent authenticated identities', async t => {
  const { boot } = await isolatedDevices(t);
  const [target, ...sources] = await Promise.all(['target','first','second','third'].map(name => boot(name)));
  await until(async () => (await Promise.all([target,...sources].map(d => d.status())))
    .every(s => s.nearbyDevices.length === 3), 'numeric discovery');
  const grant = await target.call('pair_code_reveal');
  const wrong = grant.code === '000000' ? '000001' : '000000';
  for (const [i,source] of sources.entries()) {
    await assert.rejects(source.call('pair_code_connect',{device_id:grant.id,code:wrong}),
      i === 2 ? /pair_code_locked/ : /pair_code_mismatch/);
  }
  await assert.rejects(sources[0].call('pair_code_connect',{device_id:grant.id,code:grant.code}),/pair_code_locked/);
  await assert.rejects(target.call('pair_code_reveal'), /pair_code_locked/);
  assert.equal((await target.status()).peers.length,0);
  assert.ok((await target.call('invite')).ticket);
});

test('numeric switching keeps the live peer until consent and rolls back on target failures', async t => {
  const { boot, dir } = await isolatedDevices(t);
  const [old, target, next] = await Promise.all(['old', 'target', 'next'].map(name => boot(name)));
  await until(async () => (await Promise.all([old, target, next].map(d => d.status())))
    .every(s => s.nearbyDevices.length === 2), 'switch discovery');
  const enter = (source, grant) => source.call('pair_code_connect', {device_id: grant.id, code: grant.code});
  await enter(old, await target.call('pair_code_reveal'));
  const grant = await target.call('pair_code_reveal');
  const request = () => until(async () => (await target.status()).pairCodeRequest, 'switch prompt');
  const decide = (id, accept) => target.call('pair_code_decide', {id, accept});
  const assertOld = async () => {
    const saved = JSON.parse(await fs.readFile(path.join(dir, 'target', 'state.json'), 'utf8'));
    assert.deepEqual(Object.keys(saved.peers), [old.id]);
    assert.ok((await target.status()).peers.some(p => p.id === old.id && p.online));
    assert.equal((await next.status()).peers.length, 0);
  };
  const wrong = grant.code === '000000' ? '000001' : '000000';
  await assert.rejects(enter(next, {...grant, code: wrong}), /pair_code_mismatch/);
  assert.equal((await target.status()).pairCodeRequest, null);
  let result = assert.rejects(enter(next, grant), /pair_code_declined/);
  const rejected = await request();
  assert.equal(rejected.name, 'next');
  assert.equal(rejected.previousName, 'old');
  await assertOld();
  await assert.rejects(enter(next, grant), /pair_code_busy/);
  await decide(rejected.id, false);
  await result;
  await assert.rejects(decide(rejected.id, true), /pair_code_expired/);
  await assertOld();

  const statePath = path.join(dir, 'target', 'state.json');
  await fs.rename(statePath, statePath + '.saved');
  await fs.mkdir(statePath);
  result = assert.rejects(enter(next, grant), /pair_code_storage/);
  const noStorage = await request();
  await decide(noStorage.id, true);
  await result;
  await fs.rmdir(statePath);
  await fs.rename(statePath + '.saved', statePath);
  await assertOld();

  const grantsPath = path.join(dir, 'target', 'remote-grants.json');
  await fs.mkdir(grantsPath);
  result = assert.rejects(enter(next, grant), /pair_code_cleanup/);
  const noCleanup = await request();
  await decide(noCleanup.id, true);
  await result;
  await fs.rmdir(grantsPath);
  await assertOld();

  const connected = enter(next, grant);
  const approved = await request();
  await assert.rejects(decide(rejected.id, true), /pair_code_expired/);
  await decide(approved.id, true);
  await assert.rejects(decide(approved.id, true), /pair_code_expired/);
  assert.equal((await connected).peer, target.id);
  await until(async () => {
    const [a, b] = await Promise.all([target.status(), next.status()]);
    return a.peers.length === 1 && a.peers[0].id === next.id && a.peers[0].online &&
      b.peers.length === 1 && b.peers[0].id === target.id && b.peers[0].online;
  }, 'switch did not leave only the new mutual connection');
});

test('expired or disconnected switch requests leave the former pairing in place', async t => {
  const { boot } = await isolatedDevices(t);
  const [old, target, next] = await Promise.all(['old', 'target', 'next'].map(name => boot(name)));
  await until(async () => (await Promise.all([old, target, next].map(d => d.status())))
    .every(s => s.nearbyDevices.length === 2), 'switch discovery');
  const enter = (source, grant) => source.call('pair_code_connect', {device_id: grant.id, code: grant.code});
  await enter(old, await target.call('pair_code_reveal'));
  const grant = await target.call('pair_code_reveal');
  const request = () => until(async () => (await target.status()).pairCodeRequest, 'switch prompt');
  const expired = assert.rejects(enter(next, grant), /pair_code_expired/);
  const waiting = await request();
  await expired;
  await assert.rejects(target.call('pair_code_decide', {id: waiting.id, accept: true}), /pair_code_expired/);
  const assertOld = async () => {
    const status = await target.status();
    assert.equal(status.pairCodeRequest, null);
    assert.deepEqual(status.peers.map(p => p.id), [old.id]);
    assert.equal(status.peers[0].online, true);
  };
  await assertOld();
  const interrupted = assert.rejects(enter(next, await target.call('pair_code_reveal')), /core_disconnected/);
  await request();
  await next.stop();
  await interrupted;
  await until(async () => !(await target.status()).pairCodeRequest, 'interrupted prompt remained', 24000);
  await assertOld();
});

test('isolated IPv4 discovery, dual consent, independent invitations, expiry and reconnect', async t => {
  const { boot } = await isolatedDevices(t);
  const a = await boot('first'), b = await boot('second'), c = await boot('third');
  const nearby = async (local, other) => (await local.status()).nearbyDevices.some(d => d.id === other.id);
  await until(async () => (await a.status()).nearbyDevices.length === 2, 'live multicast discovery');
  assert.ok(!await nearby(a, a));
  assert.equal((await a.status()).peers.length, 0);
  const manual = await b.call('invite');
  const expired = { ...JSON.parse(manual.ticket), expires: 1 };
  await assert.rejects(a.call('join', { ticket: JSON.stringify(expired) }), /invalid_invitation/);
  await a.call('pair_nearby', { peer: b.id });
  await assert.rejects(a.call('pair_nearby', { peer: b.id }), /pair_expired/);
  await compare(a, b, false);
  await until(() => nearby(a, b), 'retry after rejection');
  const page = process.env.NOTCH_TEST_BROWSER_CHANNEL && await devicePage(t, a, process.env.NOTCH_TEST_BROWSER_CHANNEL);
  if (page) {
    await page.locator('.notchshare-actions').filter({ hasText: 'second' }).getByRole('button', { name: '配对' }).click();
  } else {
    await a.call('pair_nearby', { peer: b.id });
  }
  await compare(a, b, true, page);
  if (page) await page.close();
  assert.ok(!await nearby(a, b));
  assert.ok(await nearby(a, c));
  await c.call('join', { ticket: manual.ticket });
  await compare(c, b, true);
  assert.equal((await b.status()).peers.length, 2);
  await a.stop();
  await until(async () => !await nearby(c, a), 'stale announcement remained');
  await assert.rejects(c.call('pair_nearby', { peer: a.id }), /pair_expired/);
  const restarted = await boot('first', a.key);
  assert.ok(restarted.id === a.id);
  await until(async () => (await restarted.status()).peers.some(p => p.id === b.id && p.online), 'trusted reconnect');
  assert.ok(!await nearby(restarted, b));
  assert.equal((await restarted.status()).pairs.length, 0);
  await restarted.call('revoke', { peer: b.id });
  await until(() => nearby(restarted, b), 'removed peer not discoverable');
  assert.equal((await restarted.status()).peers.length, 0);
  await restarted.call('pair_nearby', { peer: b.id });
  await compare(restarted, b, true);
  assert.equal((await b.status()).peers.length, 2);
  assert.ok((await b.status()).peers.some(p => p.id === c.id));
});
