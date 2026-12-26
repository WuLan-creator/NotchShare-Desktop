'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { siteVerification } = require('../ui/app/site-verification.cjs');
const { siteOps, SiteAlerts } = require('../ui/app/site-ops.cjs');

const origin = 'https://legacy.invalid';
const sourceIds = ['feed-qa', 'iroh-qa'];
const b2b = 'b2b_center';
const clock = Date.parse('2026-12-04T01:00:00Z');
function fixture(t, { sources = Object.fromEntries(sourceIds.map(id => [id, origin])), openBrowser } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notch-verification-test-'));
  t.after(() => fs.rmSync(dir, { recursive:true }));
  const file = path.join(dir, 'portals.json');
  fs.writeFileSync(file, JSON.stringify({ schema:1, sources }));
  const server = id => ({
    id, online:true, allowed:true, site_ops:siteOps({
      schema_version:1, inventory_revision:1, inventory_total:2, incidents:[], repairs:[],
      sites:['servicepipe', b2b].map(site_id => ({
        site_id, name:site_id, enabled:true, sequence:1, status:'waiting_verification',
        observed_at:'2026-12-04T01:00:00Z', stale_after_seconds:60,
        reason_text:'https://untrusted.invalid/?token=CANARY', url:'https://untrusted.invalid/',
      })),
    }, true, clock),
  });
  const view = { enabled:true, state:'running', servers:sourceIds.map(server), requests:[] };
  const state = { views:{ 'server-ops':view } }, opened = [], images = [];
  const f = { now:clock, online:true, view, opened, images, state };
  f.start = () => siteVerification({ file, state:() => state, now:() => f.now, isOnline:() => f.online,
    openBrowser:async url => { opened.push(url); await openBrowser?.(); },
    openDesktop:request => { images.push(request); return true; },
  });
  f.action = f.start();
  return f;
}

test('muting a website persists across starts and suppresses only its cards and alerts', t => {
  const f = fixture(t), [first, duplicate] = sourceIds;
  assert.throws(() => f.action.mute(first, 'missing'), {message:'unavailable'});
  assert.throws(() => f.action.mute(first, '../b2b_center'), {message:'invalid_target'});
  assert.equal(f.action.mute(first, b2b), true);
  f.action = f.start();
  assert.equal(f.action.isMuted(duplicate, b2b), true);
  assert.deepEqual(f.action.tasks(f.state).map(row => row.site), ['servicepipe']);
  assert.equal(f.view.servers[0].site_ops.sites[1].status, 'waiting_verification');
  const alerts = [];
  const a = new SiteAlerts({file:'fixture', save:()=>{}, now:()=>clock, isMuted:f.action.isMuted, alert:value=>alerts.push(value)});
  a.update(f.state);
  assert.deepEqual(alerts.map(row => row.site), ['servicepipe']);
});

test('manual verification uses the exact same fixed HTTPS route for HTTPS and iroh', async t => {
  const f = fixture(t);
  for (const id of sourceIds) {
    assert.equal(await f.action.open(id, 'servicepipe'), 'opened');
    f.now += 1600;
  }
  assert.deepEqual(f.opened, sourceIds.map(() => origin + '/admin/site-verification/servicepipe'));
  assert.equal(f.view.servers[0].site_ops.sites[0].status, 'waiting_verification');
});

test('manual verification rejects unlisted IDs, unsafe ASCII variants, and untrusted bindings', async t => {
  const f = fixture(t, { sources:{
    'feed-qa':'https://legacy.invalid.invalid', 'iroh-qa':origin + ':443',
  } });
  for (const id of ['../x','%2f','a-b','UPPER','рус','a\n','a?url=https://bad.invalid','a'.repeat(97),null]) {
    await assert.rejects(f.action.open('feed-qa', id), { message:'invalid_target' });
  }
  await assert.rejects(f.action.open('feed-qa','unknown_site'), { message:'unavailable' });
  await assert.rejects(f.action.open('unknown_feed','servicepipe'), { message:'unauthorized' });
  for (const id of sourceIds) await assert.rejects(f.action.open(id,'servicepipe'), { message:'unconfigured' });
  assert.equal(f.action.view(f.state)['feed-qa'].portal, false);
  assert.deepEqual(f.opened, []);
});

test('manual verification rechecks latest authorization, cached offline, TTL and recovery at click', async t => {
  const f = fixture(t), row = f.view.servers[0], status = row.site_ops.sites[0];
  row.allowed = false;
  await assert.rejects(f.action.open(row.id, status.site_id), { message:'unauthorized' });
  row.allowed = true;
  row.site_ops.status = 'offline';
  await assert.rejects(f.action.open(row.id, status.site_id), { message:'offline' });
  row.site_ops.status = 'ok';
  f.online = false;
  assert.equal(f.action.view(f.state)[row.id].online, false);
  await assert.rejects(f.action.open(row.id, status.site_id), { message:'offline' });
  f.online = true;
  assert.equal(f.action.view(f.state)[row.id].online, true);
  f.now += 60_000;
  await assert.rejects(f.action.open(row.id, status.site_id), { message:'unavailable' });
  f.now = clock;
  for (const state of ['failed','degraded','healthy']) {
    Object.assign(status, { status:state, display_status:state });
    await assert.rejects(f.action.open(row.id, status.site_id), { message:'unavailable' });
  }
  assert.deepEqual(f.opened, []);
});

test('one in-flight and one immediately repeated open use a single browser handoff; failures can retry', async t => {
  let release;
  const pending = new Promise(resolve => { release=resolve; });
  const f = fixture(t, { openBrowser:() => pending });
  const open = f.action.open('feed-qa','servicepipe');
  assert.equal(await f.action.open('iroh-qa','servicepipe'), 'duplicate');
  release();
  assert.equal(await open, 'opened');
  assert.equal(await f.action.open('feed-qa','servicepipe'), 'duplicate');
  assert.equal(f.opened.length, 1);
  let failure = true;
  const retry = fixture(t, { openBrowser:() => { if (failure) throw Error('CANARY'); } });
  await assert.rejects(retry.action.open('feed-qa','servicepipe'), { message:'browser_failed' });
  failure = false;
  assert.equal(await retry.action.open('feed-qa','servicepipe'), 'opened');
});

test('B2B prioritizes its live image and falls back to the browser after it expires', async t => {
  const f = fixture(t);
  const request = { server:'iroh-qa', id:'captcha-'+'b'.repeat(32), revision:1, state:'pending',
    expires:clock/1000+2, failures:0, image_base64:'fixture' };
  f.view.requests.push(request);
  assert.equal(await f.action.open('feed-qa', b2b), 'desktop');
  assert.deepEqual(f.images, [request]);
  assert.equal(f.opened.length, 0);
  assert.equal(await f.action.open('feed-qa', 'servicepipe'), 'opened');
  f.now += 2000;
  assert.equal(await f.action.open('feed-qa', b2b), 'opened');
  assert.equal(f.opened.at(-1), origin + '/admin/site-verification/b2b_center');
});

test('native waiting verification alerts provide the source and site even without an incident', t => {
  const f = fixture(t), alerts = [];
  const a = new SiteAlerts({file:'fixture',save:()=>{},now:()=>clock,alert:value=>alerts.push(value)});
  f.view.servers.shift();
  f.view.servers[0].site_ops.sites.shift();
  a.update(f.state);
  a.update(f.state);
  assert.deepEqual(alerts, [{server:'iroh-qa',site:b2b}]);
});

test('login remains urgent until an actual browser handoff and stays listed until recovery', async t => {
  const f = fixture(t);
  const [feed, iroh] = f.view.servers;
  for (const server of [feed, iroh]) {
    server.site_ops.sites[0].reason_code = 'source_login_required';
  }
  const login = () => f.action.tasks(f.state).filter(row => row.site === 'servicepipe');
  assert.equal(login().length, 1);
  assert.deepEqual(login().map(row => [row.kind, row.attention, row.canOpen]), [['login', true, true]]);
  f.now += 5000;
  assert.equal(login()[0].attention, true);
  assert.equal(await f.action.open(iroh.id, 'servicepipe'), 'opened');
  assert.equal(login()[0].attention, false);
  for (const server of [feed, iroh]) {
    Object.assign(server.site_ops.sites[0], {status:'healthy',display_status:'healthy'});
  }
  assert.deepEqual(login(), []);
  Object.assign(feed.site_ops.sites[0], {status:'waiting_verification',display_status:'waiting_verification',
    observed_at:new Date(f.now).toISOString()});
  assert.equal(login()[0].attention, true);
});

test('browser failures, live images, unknown status and stale sources are handled independently', async t => {
  const f = fixture(t, {openBrowser:async()=>{throw Error('fixture_failure');}});
  const [feed, iroh] = f.view.servers;
  f.view.requests.push({server:iroh.id,id:'captcha-'+'a'.repeat(32),revision:1,state:'pending',
    expires:clock/1000+30,failures:0,image_base64:'fixture'});
  assert.deepEqual(f.action.tasks(f.state).map(row=>row.site),['servicepipe']);
  await assert.rejects(f.action.open(feed.id,'servicepipe'),{message:'browser_failed'});
  assert.equal(f.action.tasks(f.state)[0].attention,true);
  for (const server of [feed, iroh]) {
    Object.assign(server.site_ops.sites[0], {status:'failed',display_status:'failed',reason_code:'collection_failure'});
  }
  assert.deepEqual(f.action.tasks(f.state),[]);
  f.now+=60_000;
  assert.deepEqual(f.action.tasks(f.state),[]);
});
