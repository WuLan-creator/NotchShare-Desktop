'use strict';

(function () {
  const key = 'notchshare.island-studio.tasks.v1';
  const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
  const byDeadline = (a, b) => Number(a.done) - Number(b.done)
    || (a.dueAt || Number.MAX_SAFE_INTEGER) - (b.dueAt || Number.MAX_SAFE_INTEGER);

  function create(storage, now = Date.now) {
    const items = new Map();
    let writable = true;
    let serial = 0;

    // Never overwrite a snapshot we could not read. Salvage intact rows for this session.
    try {
      const raw = storage.getItem(key);
      const rows = raw == null ? [] : JSON.parse(raw);
      writable = Array.isArray(rows);
      for (const row of writable ? rows : []) {
        const { id, text, dueAt, nextPrompt, done } = row || {};
        if (typeof id !== 'string' || !/^[a-z0-9-]+$/i.test(id) || items.has(id)
          || typeof text !== 'string' || !text.trim() || typeof done !== 'boolean'
          || !timestamp(dueAt) || !timestamp(nextPrompt) || nextPrompt < dueAt
          || (!dueAt && nextPrompt)) {
          writable = false;
          continue;
        }
        items.set(id, { id, text, dueAt, nextPrompt, done });
      }
    } catch {
      writable = false;
    }
    let persistent = writable;

    function save() {
      if (!writable) return;
      try {
        storage.setItem(key, JSON.stringify([...items.values()]));
        persistent = true;
      } catch {
        persistent = false;
      }
    }

    function list() {
      return Array.from(items.values(), task => ({ ...task })).sort(byDeadline);
    }

    return {
      get persistent() { return persistent; },
      list,
      add(text, dueAt = 0) {
        if (typeof text !== 'string' || !text.trim() || !timestamp(dueAt)) return null;
        const prefix = now().toString(36);
        let id;
        do { id = prefix + '-' + (++serial).toString(36); } while (items.has(id));
        const task = { id, text: text.trim(), dueAt, nextPrompt: dueAt, done: false };
        items.set(id, task);
        save();
        return { ...task };
      },
      complete(id, done = true) {
        const task = items.get(id);
        if (!task || typeof done !== 'boolean') return false;
        task.done = done;
        save();
        return true;
      },
      snooze(id, minutes = 10) {
        const task = items.get(id);
        const time = now();
        if (!task || task.done || !task.nextPrompt || task.nextPrompt > time
          || !Number.isFinite(minutes) || minutes <= 0) return false;
        const next = time + Math.round(minutes * 60000);
        if (!timestamp(next) || next <= time) return false;
        task.nextPrompt = next;
        save();
        return true;
      },
      remove(id) {
        if (!items.delete(id)) return false;
        save();
        return true;
      },
      due() {
        const time = now();
        return list().filter(task => !task.done && task.nextPrompt && task.nextPrompt <= time);
      },
      nextAt() {
        const time = now();
        let next = 0;
        for (const { done, nextPrompt } of items.values()) {
          if (!done && nextPrompt > time && (!next || nextPrompt < next)) next = nextPrompt;
        }
        return next;
      }
    };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { create };
  else window.StudioTasks = { create };
})();
