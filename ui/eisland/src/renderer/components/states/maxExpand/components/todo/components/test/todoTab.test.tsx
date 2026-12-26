/*
 * eIsland - A sleek, Apple Dynamic Island inspired floating widget for Windows, built with Electron.
 * https://github.com/JNTMTMTM/eIsland
 *
 * Copyright (C) 2026 JNTMTMTM
 * Copyright (C) 2026 pyisland.com
 *
 * Original author: JNTMTMTM[](https://github.com/JNTMTMTM)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 */

/**
 * @file todoTab.test.tsx
 * @description TodoTab 的真实渲染分支、用户交互与边界状态测试。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TodoItem } from '../../types/todoTypes';
import { render, value } from '../../../../test/componentHarness';
import { TodoTab as Component } from '../TodoTab';
import { TodoHeader } from '../TodoHeader';
import { TodoInputBar } from '../TodoInputBar';
import { TodoList } from '../TodoList';
const state = vi.hoisted(() => ({ todos: [] as TodoItem[], doneCount: 2, handleAdd: vi.fn(), removeTodo: vi.fn(), saveTitle: vi.fn(), setDueDate: vi.fn() }));
vi.mock('../../hooks/useTodos', () => ({ useTodos: () => state }));
vi.mock('../../../../../../../store/isLandStore', () => ({ default: {} }));
describe('TodoTab', () => {
  const now = new Date(2026, 11, 18, 14).getTime();
  const day = 86400000;
  const row = (id: number, dueAt: number | null, done = false): TodoItem =>
    ({ id, text: String(id), done, dueAt, createdAt: now - (400 - id) * day });

  beforeEach(() => {
    state.todos = [];
    vi.stubGlobal('window', { notchCandidate: {} });
    vi.spyOn(Date, 'now').mockReturnValue(now);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('opens on upcoming work even after a year of history, without reordering shared data', () => {
    const history = Array.from({ length: 365 }, (_, i) => row(i, now - (365 - i) * day, true));
    const source = [...history, row(366, now + 30 * day), row(367, now - day), row(368, now + day),
      row(369, now - 7 * day), row(370, now + 60000), row(399, null), row(400, null)];
    state.todos = Object.freeze(source.slice()) as TodoItem[];
    const listed = value(render(Component), TodoList, 'todos') as TodoItem[];
    expect(listed.slice(0, 3).map(t => t.id)).toEqual([370, 368, 366]);
    expect(listed.slice(3, 7).map(t => t.id)).toEqual([400, 399, 367, 369]);
    expect(listed.slice(7)).toEqual(history.reverse());
    expect(state.todos).toEqual(source);
  });

  it('keeps active advance reminders visible and handles date-only and rescheduled tasks', () => {
    state.todos = [row(1, now - day), row(2, now + day), row(3, now + 60000),
      { ...row(4, null), dueDate: '2026-12-18' }, row(5, now + 60000), row(6, now + day, true)];
    const advanceReminders = [1, 2, 6].map(id => ({ id, dueAt: state.todos[id - 1].dueAt, lead: 5 }));
    const ids = () => (value(render(Component, { advanceReminders }), TodoList, 'todos') as TodoItem[]).map(t => t.id);
    expect(ids()).toEqual([2, 5, 3, 4, 1, 6]);
    state.todos = state.todos.map(t => t.id === 2 ? { ...t, dueAt: now + day * 2 } : t);
    expect(ids()).toEqual([5, 3, 4, 2, 1, 6]);
  });

  it('wires hook data and all list mutation callbacks into child components', () => {
    const tree = render(Component);
    expect(value(tree, TodoHeader, 'doneCount')).toBe(2);
    expect(value(tree, TodoInputBar, 'onAdd')).toBe(state.handleAdd);
    expect(value(tree, TodoList, 'todos')).toBe(state.todos);
    expect(value(tree, TodoList, 'onRemove')).toBe(state.removeTodo);
    expect(value(tree, TodoList, 'onSaveTitle')).toBe(state.saveTitle);
    expect(value(tree, TodoList, 'onSetDueDate')).toBe(state.setDueDate);
  });
});
