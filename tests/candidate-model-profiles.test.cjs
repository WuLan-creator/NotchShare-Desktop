'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Kimi } = require('../ui/app/kimi.cjs');
const { ModelProfiles } = require('../ui/app/model-profiles.cjs');
const { baseUrl } = require('../ui/app/model-transports.cjs');
const presets = require('../ui/eisland/src/renderer/components/states/maxExpand/components/notchShare/model-presets.json');

const secret = 'fixture-secret-never-expose';
const input = { name: 'First provider', url: 'https://one.example/v1', protocol: 'chat', key: secret, models: ['one', 'two'] };
const messages = [{ role: 'system', content: 'system' }, { role: 'user', content: 'hello' }];
const reply = (...events) => new Response(events.map(event => 'data: ' + (typeof event === 'string' ? event : JSON.stringify(event)) + '\r\n\r\n').join(''));

function fixture(run, fetch) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'notch-models-'));
  const encryptionKey = crypto.randomBytes(32);
  const storage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'test_encrypted',
    encryptString(raw) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
      return Buffer.concat([iv, cipher.update(raw), cipher.final(), cipher.getAuthTag()]);
    },
    decryptString(raw) {
      const cipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, raw.subarray(0, 12));
      cipher.setAuthTag(raw.subarray(-16));
      return Buffer.concat([cipher.update(raw.subarray(12, -16)), cipher.final()]).toString();
    },
  };
  const kimi = new Kimi({ directory, storage, fetch });
  const models = new ModelProfiles({ directory, storage, kimi, fetch });
  return Promise.resolve().then(() => run({ models, kimi, storage, directory })).finally(() => {
    models.close(); kimi.close(); fs.rmSync(directory, { recursive: true });
  });
}

test('existing Kimi remains available, and profiles persist selection with encrypted credentials', () => fixture(({ models, kimi, directory, storage }) => {
  kimi.save({ key: secret + '-legacy' });
  const legacy = fs.readFileSync(kimi.file, 'utf8');
  assert.deepEqual(models.status().selected, { profileId: 'legacy-kimi-code', model: 'kimi-for-coding' });
  const { profiles } = models.save(input);
  const profile = profiles[1];
  models.select({ profileId: profile.id, model: 'two' });
  const restored = new ModelProfiles({ directory, storage, kimi });
  assert.equal(restored.status().selected.model, 'two');
  assert.ok(!fs.readFileSync(models.file, 'utf8').includes(secret));
  assert.ok(!JSON.stringify(restored.status()).includes(secret));
  assert.throws(() => models.save({ ...input, id: profile.id, url: 'https://other.example', key: '' }), /model_missing_key/);
  assert.equal(models.remove(profile.id).selected.profileId, 'legacy-kimi-code');
  assert.equal(fs.readFileSync(kimi.file, 'utf8'), legacy);
}));

test('switching a model leaves the active stream on its original API', async () => {
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const calls = [];
  await fixture(async ({ models }) => {
    const [first] = models.save(input).profiles;
    const [, second] = models.save({ ...input, url: 'https://two.example/v1', key: 'other-key', models: ['other'] }).profiles;
    const one = models.chat({ id: 'one', messages }, () => {});
    models.select({ profileId: second.id, model: 'other' });
    const two = models.chat({ id: 'two', messages }, () => {});
    release();
    await Promise.all([one, two]);
    assert.deepEqual(calls, [
      ['https://one.example/v1/chat/completions', 'Bearer ' + secret, 'one'],
      ['https://two.example/v1/chat/completions', 'Bearer other-key', 'other'],
    ]);
    assert.equal(models.status().profiles[0].id, first.id);
  }, async (url, options) => {
    calls.push([url, options.headers.Authorization, JSON.parse(options.body).model]);
    if (url.includes('one.example')) await hold;
    return reply({ choices: [{ delta: { content: 'hello' }, finish_reason: 'stop' }] });
  });
});

for (const [protocol, pathname, auth, events] of [
  ['responses', '/v1/responses', 'Authorization', [{ type: 'response.output_text.delta', delta: 'ok' }, { type: 'response.completed' }]],
  ['anthropic', '/v1/messages', 'x-api-key', [{ type: 'content_block_delta', delta: { text: 'ok' } }, { type: 'message_stop' }]],
  ['anthropic-bearer', '/v1/messages', 'Authorization', [{ type: 'content_block_delta', delta: { text: 'ok' } }, { type: 'message_stop' }]],
  ['gemini', '/v1beta/models/one:streamGenerateContent', 'x-goog-api-key', [{ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }]],
]) {
  test(protocol + ' discovers the model list and streams using its native authentication', async () => {
    await fixture(async ({ models }) => {
      const profile = { ...input, url: 'https://fixture.example', protocol, models: ['one'] };
      assert.deepEqual(await models.discover(profile), { models: ['one'] });
      models.save(profile);
      const output = [];
      await models.chat({ id: 'one', messages }, event => output.push(event.text));
      assert.deepEqual(output, ['ok']);
    }, async (url, options) => {
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers[auth], auth === 'Authorization' ? 'Bearer ' + secret : secret);
      if (options.method === 'GET') {
        return Response.json(protocol === 'gemini'
          ? { models: [{ name: 'models/one', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] }
          : { data: [{ id: 'one' }, { id: secret }] });
      }
      assert.equal(new URL(url).pathname, pathname);
      return reply(...events);
    });
  });
}

test('bundled presets are normalized and endpoints refuse credentials in URLs or public plaintext', () => {
  assert.ok(presets.length > 100);
  for (const p of presets) assert.equal(baseUrl(p.url, p.protocol), p.url);
  for (const url of ['http://public.example', 'https://key@api.example', 'https://api.example/v1?key=secret']) {
    assert.throws(() => baseUrl(url, 'chat'), /model_config/);
  }
});
