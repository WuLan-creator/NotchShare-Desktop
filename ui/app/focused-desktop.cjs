'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { atomic } = require('../updater/common.cjs');

const ADVANCE_MINUTES = [360, 180, 60, 30, 15];
const MINUTE = 60_000;

// Overlay only edits the desktop actually made. A newer island insert, removal,
// reminder or completion may already have been committed while IPC was in flight.
function mergeTodoEdit(current, { before, after }, now) {
  function index(rows) {
    if (!Array.isArray(rows) || rows.length > 1000 || JSON.stringify(rows).length > 2000000)
      throw Error('invalid_request');
    const entries = new Map();
    for (const row of rows) {
      if (!Number.isSafeInteger(row?.id) || entries.has(row.id)) throw Error('invalid_request');
      entries.set(row.id, row);
    }
    return entries;
  }
  const base = index(before), edits = index(after);
  const fields = ['text', 'description', 'done', 'dueAt', 'dueDate', 'priority', 'size', 'subTodos'];
  const next = current.filter(t => !base.has(t.id) || edits.has(t.id)).map(t => {
    const old = base.get(t.id), edit = edits.get(t.id);
    if (!old || !edit) return t;
    const item = { ...t };
    for (const key of fields) if (!isDeepStrictEqual(old[key], edit[key])) item[key] = edit[key];
    return item;
  });
  const occupied = new Set(current.map(t => t.id));
  let serial = Math.max(now, ...occupied, ...edits.keys()) + 1;
  for (const [id, row] of edits) {
    if (base.has(id)) continue;
    next.push(occupied.has(id) ? { ...row, id: serial++ } : row);
  }
  return next;
}

class FocusedDesktop {
  constructor({ directory, window, screen, changed, attention, todosChanged = () => {}, setBounds, manageWindow = true, now = Date.now }) {
    Object.assign(this, { window, screen, changed, attention, todosChanged, now, manageWindow });
    this.setBounds = setBounds || (bounds => window.setBounds(bounds));
    this.file = path.join(directory, 'focused-desktop.json');
    this.todoFile = path.join(directory, 'eIsland_store', 'todos.json');
    this.advanceFile = path.join(directory, 'todo-advance-reminders.json');
    this.expanded = false;
    this.error = '';
    this.prompts = [];
    this.position = { side: 'top', x: null, y: null };
    this.todos = [];
    try {
      if (fs.existsSync(this.file)) this.position = { ...this.position, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
      if (fs.existsSync(this.todoFile)) {
        const rows = JSON.parse(fs.readFileSync(this.todoFile, 'utf8'));
        if (!Array.isArray(rows)) throw Error();
        this.todos = rows;
        this.restorePrompts();
      }
    } catch { this.error = 'desktop_storage_failed'; this.storageInvalid = true; }
    this.advanceSent = new Map();
    try {
      const entries = JSON.parse(fs.readFileSync(this.advanceFile, 'utf8'));
      for (const entry of Array.isArray(entries) ? entries.slice(0, 1000) : []) {
        if (Number.isSafeInteger(entry?.id) && Number.isSafeInteger(entry.dueAt) && ADVANCE_MINUTES.includes(entry.lead)) {
          this.advanceSent.set(entry.id, entry);
        }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('todo_advance_storage_failed');
    }
    this.resize = () => { if (!this.drag) this.apply(); };
    screen.on('display-metrics-changed', this.resize);
    screen.on('display-removed', this.resize);
    this.timer = setInterval(() => this.tick(), 1000);
    this.apply();
  }
  state() {
    const advanceReminders = this.todos.flatMap(todo => {
      const entry = this.advanceSent.get(todo.id);
      return !todo.done && entry?.pending === true && entry.dueAt === todo.dueAt
        ? [{ id: entry.id, dueAt: entry.dueAt, lead: entry.lead, text: todo.text }] : [];
    }).sort((a, b) => a.dueAt - b.dueAt);
    return { expanded: this.expanded, side: this.position.side, todos: this.todos, prompts: this.prompts, advanceReminders, error: this.error };
  }
  publish() { this.changed(this.state()); }
  saveAdvance(next) {
    fs.mkdirSync(path.dirname(this.advanceFile), { recursive: true });
    atomic(this.advanceFile, [...next.values()]);
    this.advanceSent = next;
    this.publish();
  }
  apply() {
    if (!this.manageWindow || this.window.isDestroyed()) return;
    const point = Number.isFinite(this.position.x) && Number.isFinite(this.position.y)
      ? { x: this.position.x, y: this.position.y } : this.screen.getPrimaryDisplay().workArea;
    const area = this.screen.getDisplayNearestPoint(point).workArea;
    const vertical = this.position.side === 'left';
    const width = Math.min(area.width, this.expanded ? 560 : vertical ? 88 : 570);
    const height = Math.min(area.height, this.expanded ? 470 : vertical ? 304 : 64);
    const fallbackX = Math.round(area.x + (area.width - width) / 2);
    const fallbackY = vertical ? Math.round(area.y + area.height / 3) : area.y + 8;
    const x = vertical ? area.x : Math.max(area.x, Math.min(area.x + area.width - width, this.position.x ?? fallbackX));
    const y = Math.max(area.y, Math.min(area.y + area.height - height, this.position.y ?? fallbackY));
    this.setBounds({ x: Math.round(x), y: Math.round(y), width, height });
    this.window.setShape([{ x: 0, y: 0, width, height }]);
    this.window.setIgnoreMouseEvents(false);
    this.window.webContents.setZoomFactor(1);
  }
  restorePrompts() {
    // A null nextPrompt on a dated task means the reminder fired and awaits a choice.
    this.prompts = this.todos.filter(todo => !todo.done && Number.isFinite(todo.dueAt) && todo.nextPrompt === null)
      .map(todo => todo.id);
  }
  canRestorePrompts() {
    // Only used when a staged update is ready to restart. No polling of the todo file.
    if (this.storageInvalid || this.error) return false;
    if (!this.prompts.length) return true;
    try {
      const saved = JSON.parse(fs.readFileSync(this.todoFile, 'utf8'));
      return Array.isArray(saved) && JSON.stringify(saved) === JSON.stringify(this.todos);
    } catch { return false; }
  }
  saveTodos(next) {
    if (this.storageInvalid) throw Error('desktop_storage_failed');
    fs.mkdirSync(path.dirname(this.todoFile), { recursive: true });
    try { atomic(this.todoFile, next); }
    catch { this.error = 'desktop_storage_failed'; this.publish(); throw Error(this.error); }
    this.todos = next;
    this.todosChanged(next);
    this.error = '';
    this.restorePrompts();
    this.publish();
  }
  replaceTodos(rows) {
    if (rows?.kind === 'todo-edit-v1') rows = mergeTodoEdit(this.todos, rows, this.now());
    if (!Array.isArray(rows) || rows.length > 1000 || JSON.stringify(rows).length > 2000000) throw Error('invalid_request');
    const ids = new Set();
    const next = rows.map(row => {
      if (!row || !Number.isSafeInteger(row.id) || ids.has(row.id) || typeof row.text !== 'string' || !row.text.trim() || row.text.length > 2000 || typeof row.done !== 'boolean') throw Error('invalid_request');
      ids.add(row.id);
      const dueAt = row.dueAt || null;
      if (dueAt !== null && (!Number.isSafeInteger(dueAt) || dueAt < 0 || dueAt > 8640000000000000)) throw Error('invalid_request');
      const old = this.todos.find(t => t.id === row.id);
      return { ...row, dueAt, nextPrompt: old && old.dueAt === dueAt ? old.nextPrompt : dueAt };
    });
    this.saveTodos(next);
    return true;
  }
  advanceTick(now) {
    if (this.storageInvalid) return;
    const entries = [];
    for (const todo of this.todos) {
      if (todo.done || !Number.isSafeInteger(todo.id) || !Number.isSafeInteger(todo.dueAt) || todo.dueAt <= now) continue;
      const lead = ADVANCE_MINUTES.findLast(minutes => todo.dueAt - minutes * MINUTE <= now);
      if (lead === undefined || now - (todo.dueAt - lead * MINUTE) >= MINUTE) continue;
      const previous = this.advanceSent.get(todo.id);
      if (previous?.dueAt === todo.dueAt && previous.lead <= lead) continue;
      entries.push({ id: todo.id, dueAt: todo.dueAt, lead, pending: true });
    }
    if (!entries.length) return;
    const ids = new Set(this.todos.map(todo => todo.id));
    const next = new Map([...this.advanceSent].filter(([id]) => ids.has(id)));
    for (const entry of entries) next.set(entry.id, entry);
    try { this.saveAdvance(next); }
    catch { console.error('todo_advance_storage_failed'); }
  }
  tick() {
    const now = this.now();
    this.advanceTick(now);
    const due = this.todos.filter(todo => {
      const reminder = todo.nextPrompt === undefined ? todo.dueAt : todo.nextPrompt;
      return !todo.done && Number.isFinite(todo.dueAt) && Number.isFinite(reminder) && reminder <= now;
    });
    if (!due.length) return;
    const ids = new Set(due.map(t => t.id));
    try {
      this.saveTodos(this.todos.map(t => ids.has(t.id) ? { ...t, nextPrompt: null } : t));
      this.expanded = true;
      this.apply();
      this.publish();
      this.attention();
    } catch { /* Error is exposed by saveTodos. */ }
  }
  action(action, fields) {
    if (action === 'desktop_state') return this.state();
    if (action === 'todo_advance_ack') {
      if (!Array.isArray(fields.entries) || fields.entries.length > 1000) throw Error('invalid_request');
      const next = new Map(this.advanceSent);
      let changed = false;
      for (const reported of fields.entries) {
        const entry = next.get(reported?.id);
        if (entry?.pending === true && entry.dueAt === reported.dueAt && entry.lead === reported.lead) {
          next.set(entry.id, { ...entry, pending: false });
          changed = true;
        }
      }
      if (changed) {
        try { this.saveAdvance(next); }
        catch { throw Error('desktop_storage_failed'); }
      }
      return this.state();
    }
    if (action === 'desktop_expand') {
      this.expanded = fields.expanded === true;
      this.apply(); this.publish();
      return this.state();
    }
    if (action === 'desktop_drag') {
      if (fields.active === true && !this.drag) {
        this.drag = { cursor: this.screen.getCursorScreenPoint(), bounds: this.window.getBounds() };
        this.dragTimer = setInterval(() => {
          if (!this.drag || this.window.isDestroyed()) return;
          const p = this.screen.getCursorScreenPoint(), start = this.drag;
          this.window.setPosition(start.bounds.x + p.x - start.cursor.x, start.bounds.y + p.y - start.cursor.y);
        }, 16);
      } else if (fields.active !== true && this.drag) {
        clearInterval(this.dragTimer); this.drag = null;
        const b = this.window.getBounds(), area = this.screen.getDisplayMatching(b).workArea;
        const next = { side: b.x <= area.x + 40 ? 'left' : 'top', x: b.x, y: b.y };
        try { atomic(this.file, next); this.position = next; this.error = ''; }
        catch { this.error = 'desktop_storage_failed'; }
        this.apply(); this.publish();
      }
      return this.state();
    }
    if (action === 'todo_add') {
      if (typeof fields.text !== 'string' || !fields.text.trim() || fields.text.length > 2000 || this.todos.length >= 1000) throw Error('invalid_request');
      const dueAt = fields.dueAt || null;
      if (dueAt !== null && (!Number.isSafeInteger(dueAt) || dueAt < 0 || dueAt > 8640000000000000)) throw Error('invalid_request');
      const id = Math.max(this.now(), ...this.todos.map(t => Number(t.id) + 1 || 0));
      this.saveTodos([...this.todos, { id, text: fields.text.trim(), done: false, createdAt: this.now(), dueAt, nextPrompt: dueAt, subTodos: [] }]);
    } else if (action === 'todo_update') {
      const task = this.todos.find(t => t.id === fields.id);
      if (!task || !['done', 'later', 'schedule', 'remove'].includes(fields.operation)) throw Error('invalid_request');
      if (fields.operation === 'remove') this.saveTodos(this.todos.filter(t => t.id !== task.id));
      else {
        const next = { ...task };
        if (fields.operation === 'done') next.done = fields.done === true;
        if (fields.operation === 'later') {
          if (!this.prompts.includes(task.id) || !Number.isSafeInteger(fields.nextPrompt) ||
              fields.nextPrompt <= this.now() || fields.nextPrompt > 8640000000000000) throw Error('invalid_request');
          next.nextPrompt = fields.nextPrompt;
        }
        if (fields.operation === 'schedule') {
          if (fields.dueAt !== null && (!Number.isSafeInteger(fields.dueAt) || fields.dueAt < 0 || fields.dueAt > 8640000000000000)) throw Error('invalid_request');
          next.dueAt = fields.dueAt; next.nextPrompt = fields.dueAt;
        }
        this.saveTodos(this.todos.map(t => t.id === task.id ? next : t));
      }
    } else throw Error('unknown_action');
    return this.state();
  }
  close() {
    clearInterval(this.timer); clearInterval(this.dragTimer);
    this.screen.removeListener('display-metrics-changed', this.resize);
    this.screen.removeListener('display-removed', this.resize);
  }
}
module.exports = { FocusedDesktop };
