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
 * @file useTodosShared.test.ts
 * @description 验证 NotchShare 桌面待办加载、迁移和灵动岛更新的顺序。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithHooks, resetLifecycle, runEffects, unmountHooks } from '../../../setting/hooks/test/settingsCoverageHarness';
import { useTodos } from '../useTodos';

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  ...(await import('../../../../../../test/elementHarness')).hookMocks,
  ...(await import('../../../setting/hooks/test/settingsCoverageHarness')).lifecycleHooks
}));

const api = {
  storeRead: vi.fn<Window['api']['storeRead']>(),
  storeWrite: vi.fn<Window['api']['storeWrite']>(),
  onSettingsChanged: vi.fn<Window['api']['onSettingsChanged']>()
};
const cache = { getItem: vi.fn<Storage['getItem']>(), setItem: vi.fn<Storage['setItem']>() };
const task = { id: 1, text: 'First', createdAt: 1, done: false, priority: 'P0', description: 'Notes' };

/** 执行首次读取和随后提交的持久化 effect。 */
async function commit() {
  renderWithHooks(useTodos);
  runEffects();
  await Promise.resolve();
  await Promise.resolve();
  const result = renderWithHooks(useTodos);
  runEffects();
  return result;
}

beforeEach(() => {
  resetLifecycle();
  vi.clearAllMocks();
  api.onSettingsChanged.mockReturnValue(() => {});
  api.storeWrite.mockResolvedValue(true);
  cache.getItem.mockReturnValue(JSON.stringify([task]));
  vi.stubGlobal('window', Object.assign(new EventTarget(), { api, notchCandidate: {} }));
  vi.stubGlobal('localStorage', cache);
});

afterEach(() => {
  unmountHooks();
  vi.unstubAllGlobals();
});

describe('NotchShare shared todo list', () => {
  it('locates the added row by ID instead of scrolling to old completed work', async () => {
    api.storeRead.mockResolvedValue([{ ...task, done: true }]);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
    const scrollIntoView = vi.fn();
    const querySelector = vi.fn(() => ({ scrollIntoView }));
    const view = await commit();
    view.listRef.current = { querySelector } as unknown as HTMLDivElement;
    view.setInput('Next');
    (await commit()).confirmAdd(Date.now() + 60000);
    const added = (await commit()).todos[1];
    frames.forEach(fn => fn(0));
    expect(querySelector).toHaveBeenCalledWith(`[data-todo-reminder-id="${added.id}"]`);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('keeps a cleared list empty without writing or restoring cached tasks', async () => {
    api.storeRead.mockResolvedValue([]);
    expect((await commit()).todos).toEqual([]);
    expect(api.storeRead).toHaveBeenCalledWith('todos', true);
    expect(cache.getItem).not.toHaveBeenCalled();
    expect(cache.setItem).toHaveBeenCalledWith('eIsland_todos', '[]');
    expect(api.storeWrite).not.toHaveBeenCalled();
  });

  it('writes only after a desktop edit and keeps reminder metadata and subtasks', async () => {
    const row = { ...task, dueAt: 2, nextPrompt: null, subTodos: [{ id: 4, text: 'Child', done: false }] };
    api.storeRead.mockResolvedValue([row]);
    const view = await commit();
    expect(api.storeWrite).not.toHaveBeenCalled();
    view.toggleDone(row.id);
    await commit();
    expect(api.storeWrite).toHaveBeenCalledExactlyOnceWith('todos', {
      kind: 'todo-edit-v1', before: view.todos, after: [expect.objectContaining({
        ...row, done: true, subTodos: [expect.objectContaining(row.subTodos[0])]
      })]
    });
  });

  it('migrates the legacy list once when no store exists', async () => {
    api.storeRead.mockResolvedValue(null);
    const view = await commit();
    expect(view.todos).toMatchObject([task]);
    expect(api.storeWrite).toHaveBeenCalledExactlyOnceWith('todos', {
      kind: 'todo-edit-v1', before: [], after: view.todos
    });
  });

  it.each(['rejected', 'invalid'])('leaves a %s store untouched', async (outcome) => {
    if (outcome === 'rejected') api.storeRead.mockRejectedValue(new Error('read failed'));
    else api.storeRead.mockResolvedValue({ invalid: true });
    await commit();
    expect(cache.getItem).not.toHaveBeenCalled();
    expect(cache.setItem).not.toHaveBeenCalled();
    expect(api.storeWrite).not.toHaveBeenCalled();
  });

  it('keeps a live island update ahead of a late first read without echoing it', async () => {
    let finish!: (value: unknown) => void;
    api.storeRead.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await commit();
    const [[push]] = api.onSettingsChanged.mock.calls;
    push('store:todos', [task]);
    finish([]);
    const view = await commit();
    expect(view.todos).toMatchObject([task]);
    expect(cache.setItem).toHaveBeenLastCalledWith('eIsland_todos', JSON.stringify(view.todos));
    expect(api.storeWrite).not.toHaveBeenCalled();
    view.saveTitle(1, 'Edited');
    await commit();
    expect(api.storeWrite).toHaveBeenCalledExactlyOnceWith('todos', {
      kind: 'todo-edit-v1', before: view.todos, after: [expect.objectContaining({ text: 'Edited' })]
    });
  });

  it('sends the full change set for one render and starts the next edit at the last submission', async () => {
    api.storeRead.mockResolvedValue([task]);
    const loaded = await commit();
    loaded.toggleDone(task.id);
    loaded.saveTitle(task.id, 'Changed');
    const first = await commit();
    expect(first.todos).toMatchObject([{ done: true, text: 'Changed' }]);
    expect(api.storeWrite).toHaveBeenCalledExactlyOnceWith('todos', {
      kind: 'todo-edit-v1', before: loaded.todos, after: first.todos
    });
    first.saveDesc(task.id, 'More');
    const second = await commit();
    expect(api.storeWrite).toHaveBeenNthCalledWith(2, 'todos', {
      kind: 'todo-edit-v1', before: first.todos, after: second.todos
    });
    const [[push]] = api.onSettingsChanged.mock.calls;
    push('store:todos', [...second.todos, { ...task, id: 2 }]);
    const merged = await commit();
    expect(api.storeWrite).toHaveBeenCalledTimes(2);
    merged.removeTodo(1);
    const final = await commit();
    expect(final.todos).toMatchObject([{ id: 2 }]);
    expect(api.storeWrite).toHaveBeenNthCalledWith(3, 'todos', {
      kind: 'todo-edit-v1', before: merged.todos, after: final.todos
    });
  });
});
