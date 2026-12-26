'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const filename = require.resolve('../ui/app/island-studio/tasks.js');
const { create } = require(filename);

function storage() {
  const data = new Map();
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value)
  };
}

test('plain browser script exposes the same model without dependencies', () => {
  const window = {};
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { window });
  const db = storage();
  const store = window.StudioTasks.create(db);
  assert.equal(store.list().length, 0);
  store.add('  确认会议资料  ');
  assert.equal(create(db).list()[0].text, '确认会议资料');
});

test('same-tick additions, snapshots, deadline ordering and clearing survive reopens', () => {
  const db = storage();
  const open = () => create(db, () => 100);
  const a = open();
  const memo = a.add('memo');
  const late = a.add('late', 120);
  const b = open();
  const early = b.add('early', 50);
  early.text = 'ignored';
  b.list()[0].text = 'ignored';
  b.due()[0].done = true;
  assert.deepEqual(b.list().map(t => t.text), ['early', 'late', 'memo']);
  assert.equal(b.complete(early.id), true);
  assert.deepEqual(open().list().map(t => t.text), ['late', 'memo', 'early']);
  for (const row of [memo, late, early]) assert.equal(b.remove(row.id), true);
  assert.deepEqual(open().list(), []);
});

test('only the nearest future prompt arms a timer and snooze retains the deadline', () => {
  let time = 100;
  const db = storage();
  const open = () => create(db, () => time);
  const store = open();
  const first = store.add('first', 110);
  const second = store.add('second', 200);
  store.add('undated');
  assert.equal(store.nextAt(), 110);
  assert.deepEqual(store.due(), []);
  time = 110;
  assert.deepEqual(store.due(), [first]);
  assert.equal(store.nextAt(), 200);
  assert.equal(store.snooze(first.id), true);
  const resumed = open();
  assert.deepEqual(resumed.due(), []);
  assert.equal(resumed.nextAt(), 200);
  resumed.complete(second.id);
  assert.equal(resumed.nextAt(), 600110);
  time = 600110;
  assert.deepEqual(resumed.due(), [{ ...first, nextPrompt: time }]);
  assert.equal(resumed.nextAt(), 0);
  resumed.complete(first.id);
  assert.deepEqual(resumed.due(), []);
  resumed.complete(first.id, false);
  assert.equal(resumed.snooze(first.id, 1), true);
  assert.equal(resumed.nextAt(), time + 60000);
  resumed.remove(first.id);
  assert.equal(resumed.nextAt(), 0);
});

test('invalid dates, text, IDs and snooze requests leave tasks untouched', () => {
  const store = create(storage(), () => 100);
  for (const time of [NaN, Infinity, 8.65e15, -1, 0.25, null, '5']) {
    assert.equal(store.add('oops', time), null);
  }
  assert.equal(store.add('   '), null);
  assert.equal(store.add(null), null);
  assert.equal(store.complete('missing'), false);
  assert.equal(store.remove('missing'), false);
  const task = store.add('due', 90);
  for (const minutes of [0, -1, NaN, Infinity, '5', 1e15]) {
    assert.equal(store.snooze(task.id, minutes), false);
  }
  assert.deepEqual(store.list(), [task]);
  assert.equal(store.snooze(store.add('memo').id), false);
  assert.equal(store.snooze(store.add('later', 200).id), false);
  store.complete(task.id);
  assert.equal(store.snooze(task.id), false);
});

test('damaged or inaccessible storage never gets overwritten, valid rows remain readable', () => {
  const good = create(storage(), () => 100).add('good', 90);
  for (const raw of ['{', '{}', JSON.stringify([null, good, good, { ...good, id: 'b', dueAt: -1 }])]) {
    let writes = 0;
    const store = create({ getItem: () => raw, setItem: () => { writes++; } });
    assert.equal(store.persistent, false);
    assert.deepEqual(store.list(), raw.startsWith('[') ? [good] : []);
    store.add('session only');
    assert.equal(writes, 0);
  }
  const blocked = create({ getItem() { throw Error('denied'); } });
  assert.equal(blocked.persistent, false);
  assert.equal(blocked.add('session only').text, 'session only');
});

test('write errors retain in-memory changes and retry the full snapshot', () => {
  const db = storage();
  const setItem = db.setItem;
  db.setItem = () => { throw Error('quota'); };
  const store = create(db);
  store.add('one');
  assert.equal(store.persistent, false);
  assert.equal(store.list().length, 1);
  db.setItem = setItem;
  store.add('two');
  assert.equal(store.persistent, true);
  assert.deepEqual(create(db).list(), store.list());
});
