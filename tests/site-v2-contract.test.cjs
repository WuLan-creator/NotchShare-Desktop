'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {snapshot, action, grant} = require('../ui/app/site-v2-contract.cjs');

const OBSERVED_AT = '2026-12-18T11:00:00Z';
const EXPIRES_AT = '2026-12-18T11:02:00Z';
const NOW = Date.parse(OBSERVED_AT);
const ACCESS = {canAct: true, now: NOW};
const REQUEST = 'f20746fe-ad7a-4a21-bd96-1f99216cac56';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+jkQAAAAASUVORK5CYII=';
const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP7//2Q==';

const approval = {
  id: 'req_88', revision: 1, kind: 'approval', title: '申请访问', body: '需要核对资料', expires_at: EXPIRES_AT,
  options: [{id: 'approve', label: '同意', style: 'primary'}, {id: 'deny', label: '拒绝', style: 'danger', confirm: true}],
};
const captcha = {
  id: 'cap_17', revision: 3, kind: 'captcha', title: '需要人工输入', expires_at: EXPIRES_AT,
  input: {max_length: 12}, image: {mime: 'image/png', data: PNG}, refreshable: true,
};
const shortText = {
  id: 'text_5', revision: 0, kind: 'text', title: '填写备注', expires_at: EXPIRES_AT, input: {max_length: 16},
};
const status = {id: 'site_a', name: '交易中心', state: 'error', reason: 'HTTP 403', since: OBSERVED_AT};
const receipt = {request_id: REQUEST, task_id: 'cap_17', revision: 2, state: 'refreshed'};
const sample = (overrides = {}) => ({
  schema: 'notchshare.site.v2', site: {name: '示例平台'}, observed_at: OBSERVED_AT, ttl_seconds: 120,
  status: [status], tasks: [approval, captcha, shortText], receipts: [receipt], ...overrides,
});

test('a missing verification image only allows explicit recovery and leaves a same-site link', () => {
  const {image,...waiting} = captcha;
  const recovery = {...waiting,id:'refresh_cap_17',needs_image:true};
  const input = sample({tasks:[],captcha_recovery:[recovery],status:[
    {...status,action_path:'/admin/verification'},
    {...status,id:'different',action_path:'//another.example/here'},
  ]});
  const result = snapshot(input, ACCESS);
  assert.deepEqual(result.tasks, [recovery]);
  assert.equal(result.status[0].action_path, '/admin/verification');
  assert.equal(result.status[1].action_path, undefined);
  assert.deepEqual(snapshot(input, {now:NOW}).tasks, []);
  assert.deepEqual(action(result.tasks[0], {refresh:true}, REQUEST, NOW),
    {task_id:recovery.id,revision:recovery.revision,request_id:REQUEST,refresh:true});
  assert.throws(()=>action(result.tasks[0], {answer:'sample'}, REQUEST, NOW), /invalid_action/);
  assert.throws(()=>snapshot(sample({tasks:[recovery]}), ACCESS), /invalid_snapshot/);
  assert.throws(()=>snapshot({...input,captcha_recovery:[{...recovery,image}]}, ACCESS), /invalid_snapshot/);
});

test('snapshot preserves contract fields and strips unknown fields at every level', () => {
  const raw = sample({
    site: {name: '示例平台', url: 'https://invalid.example/'},
    status: [{...status, html: '<iframe>'}],
    tasks: [
      {...approval, method: 'DELETE', options: [{...approval.options[0], href: 'https://invalid.example/'}, approval.options[1]]},
      {...captcha, auto_allowed: true, image: {...captcha.image, url: 'https://invalid.example/'}, input: {...captcha.input, value: 'prefill'}},
      {...shortText, refreshable: true},
    ],
    receipts: [{...receipt, answer: 'private'}],
    extra: {task: 'auto_submit'},
  });
  const normalized = snapshot(raw, ACCESS);
  assert.deepEqual(normalized, sample());
  assert.notStrictEqual(normalized.tasks[0].options[1], raw.tasks[0].options[1]);
  assert.deepEqual(snapshot(sample({tasks: undefined, receipts: undefined}), ACCESS), sample({tasks: [], receipts: []}));
});

test('read-only snapshots discard tasks and receipts without parsing them', () => {
  for (const options of [{now: NOW}, {canAct: false, now: NOW}, {canAct: 'true', now: NOW}]) {
    assert.deepEqual(snapshot(sample(), options), sample({tasks: [], receipts: []}));
    assert.deepEqual(snapshot(sample({tasks: 'malformed', receipts: {token: 'private'}}), options),
      sample({tasks: [], receipts: []}));
  }
});

test('malformed status, observation times and TTL fail validation', () => {
  for (const malformed of [
    null, [], sample({schema: 'website.v1'}), sample({site: {name: ' '}}), sample({status: null}),
    sample({status: Array.from({length: 65}, (_, i) => ({...status, id: `site_${i}`}))}),
    sample({status: [status, status]}), sample({status: [{...status, id: '../site'}]}),
    sample({status: [{...status, state: 'critical'}]}), sample({status: [{...status, reason: 'error\u202e'}]}),
    sample({status: [{...status, name: 'x'.repeat(129)}]}), sample({status: [{...status, since: 'yesterday'}]}),
    sample({ttl_seconds: '120'}), sample({ttl_seconds: 0}), sample({ttl_seconds: 3601}),
    sample({ttl_seconds: 2.5}), sample({observed_at: '2025-02-29T00:00:00Z'}),
    sample({observed_at: '2026-12-18T11:00:31Z'}),
  ]) assert.throws(() => snapshot(malformed, ACCESS), /^Error: invalid_snapshot$/);
  assert.equal(snapshot(sample({ttl_seconds: 1}), ACCESS).ttl_seconds, 1);
  assert.equal(snapshot(sample({ttl_seconds: 3600}), ACCESS).ttl_seconds, 3600);
  for (const state of ['ok', 'warning', 'error', 'unknown']) {
    const row = {id: 'source_b', name: '采购网', state};
    assert.deepEqual(snapshot(sample({status: [row]}), ACCESS).status, [row]);
  }
});

test('snapshot keeps stale observations and closed or expired tasks for display reconciliation', () => {
  const states = ['accepted', 'rejected', 'expired', 'handled_elsewhere'];
  const tasks = [approval, ...states.map(state => ({...approval, id: state, state}))];
  const doc = sample({tasks});
  assert.deepEqual(snapshot(doc, {canAct: true, now: Date.parse(EXPIRES_AT) + 1}), doc);
});

test('task IDs and revisions, supported kinds and kind-specific fields are validated', () => {
  for (const tasks of [
    [null], [approval, {...approval, revision: 2}], [{...approval, id: '__proto__'}],
    [{...approval, revision: -1}], [{...approval, revision: 1.5}], [{...approval, revision: 2 ** 53}],
    [{...approval, expires_at: 'tomorrow'}], [{...approval, kind: 'command'}], [{...approval, state: 'submit_now'}],
    [{...approval, options: []}], [{...approval, options: [approval.options[0], approval.options[0]]}],
    [{...approval, options: [approval.options[0], {...approval.options[1], confirm: 'true'}]}],
    [{...captcha, refreshable: 'true'}], [{...shortText, input: {max_length: 0}}],
    [{...shortText, input: {max_length: 129}}],
  ]) assert.throws(() => snapshot(sample({tasks}), ACCESS), /^Error: invalid_snapshot$/);
});

test('PNG and JPEG are accepted within base64 byte and dimension limits', () => {
  const pngBytes = Buffer.from(PNG, 'base64');
  const pngWithSize = (width, height) => {
    const bytes = Buffer.from(pngBytes);
    bytes.writeUInt32BE(width, 16);
    bytes.writeUInt32BE(height, 20);
    return bytes.toString('base64');
  };
  const pngToBytes = size => Buffer.concat([pngBytes, Buffer.alloc(size - pngBytes.length)]).toString('base64');
  const withImage = image => sample({tasks: [{...captcha, image}]});
  for (const image of [captcha.image, {mime: 'image/jpeg', data: JPEG},
    {mime: 'image/png', data: pngWithSize(4096, 1024)}, {mime: 'image/png', data: pngToBytes(256 * 1024)}]) {
    assert.deepEqual(snapshot(withImage(image), ACCESS).tasks[0].image, image);
  }
  for (const image of [
    {mime: 'image/svg+xml', data: PNG}, {mime: 'image/jpeg', data: PNG}, {mime: 'image/png', data: JPEG},
    {mime: 'image/png', data: `data:image/png;base64,${PNG}`}, {mime: 'image/png', data: PNG.slice(0, -1)},
    {mime: 'image/png', data: PNG.slice(0, -2) + 'J='}, {mime: 'image/png', data: pngToBytes(256 * 1024 + 1)},
    {mime: 'image/png', data: pngWithSize(0, 1)}, {mime: 'image/png', data: pngWithSize(4097, 1)},
    {mime: 'image/png', data: pngWithSize(4096, 1025)},
  ]) assert.throws(() => snapshot(withImage(image), ACCESS), /^Error: invalid_snapshot$/);
});

test('receipts retain only request ID, task ID, revision and result state', () => {
  for (const state of ['accepted', 'rejected', 'refreshed', 'expired', 'handled_elsewhere']) {
    const expected = {...receipt, state};
    assert.deepEqual(snapshot(sample({receipts: [{...expected, debug: 'private'}]}), ACCESS).receipts, [expected]);
  }
  for (const receipts of [[{...receipt, state: 'pending'}], [{...receipt, revision: '1'}],
    [{...receipt, task_id: 'invalid id'}], [{...receipt, request_id: 'unknown'}],
    [receipt, {...receipt, request_id: REQUEST.toUpperCase()}]]) {
    assert.throws(() => snapshot(sample({receipts}), ACCESS), /^Error: invalid_snapshot$/);
  }
});

test('action uses the current task identifiers and a single supported proposal', () => {
  const [shownApproval, shownCaptcha, shownText] = snapshot(sample(), ACCESS).tasks;
  for (const [task, input] of [
    [shownApproval, {option: 'approve'}], [shownApproval, {option: 'deny'}],
    [shownCaptcha, {answer: ' 007K '}], [shownCaptcha, {refresh: true}], [shownText, {answer: '核对完毕'}],
  ]) {
    assert.deepEqual(action(task, input, REQUEST, NOW), {task_id: task.id, revision: task.revision, request_id: REQUEST, ...input});
  }
});

test('action rejects stale tasks, undisplayed options and malformed or spoofed proposals', () => {
  for (const [task, input, requestId = REQUEST, now = NOW] of [
    [approval, {option: 'unknown'}], [approval, {option: 'approve', answer: 'x'}],
    [approval, {option: 'approve', revision: 2}], [approval, {option: 'approve', request_id: REQUEST}],
    [approval, {option: 'approve'}, 'invalid'], [approval, {option: 'approve'}, REQUEST, Date.parse(EXPIRES_AT)],
    [{...approval, state: 'handled_elsewhere'}, {option: 'approve'}],
    [captcha, {answer: '    '}], [captcha, {answer: '1234567890123'}], [captcha, {answer: 'a\nb'}],
    [captcha, {refresh: false}], [{...captcha, refreshable: false}, {refresh: true}],
    [shortText, {refresh: true}], [shortText, {}], [shortText, []], [shortText, {answer: 123}],
  ]) assert.throws(() => action(task, input, requestId, now), /^Error: invalid_action$/);
});

test('grant accepts a known subset of requested scopes and only returns token and scopes', () => {
  const full = {token: 'test_credential.123', scopes: ['status', 'tasks']};
  const readOnly = {...full, scopes: ['status']};
  assert.deepEqual(grant({...full, url: 'https://invalid.example/'}, full.scopes), full);
  assert.deepEqual(grant(readOnly, full.scopes), readOnly);
  assert.deepEqual(grant(readOnly, readOnly.scopes), readOnly);
  assert.throws(() => grant(full, readOnly.scopes), /^Error: invalid_grant$/);
  assert.throws(() => grant(readOnly, ['status', 'tasks', 'admin']), /^Error: invalid_grant$/);
  for (const invalid of [null, {...full, token: ''}, {...full, token: 'x\r\nheader: value'},
    {...full, token: 'x'.repeat(4097)}, {...full, scopes: ['tasks']}, {...full, scopes: ['status', 'admin']},
    {...full, scopes: ['status', 'status']}, {...full, scopes: 'status'}]) {
    assert.throws(() => grant(invalid, full.scopes), /^Error: invalid_grant$/);
  }
});
