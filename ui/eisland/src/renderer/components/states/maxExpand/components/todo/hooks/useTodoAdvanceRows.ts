import { useEffect, useMemo, useRef, type RefObject } from 'react';
import type { TodoAdvanceReminder } from '@notchshare/../sdk/candidate';
import useIslandStore from '../../../../../../store/isLandStore';
import type { TodoItem } from '../types/todoTypes';
import { orderTodos } from '../../../../../../../../../app/todo-order.cjs';

export function useTodoAdvanceRows(
  todos: TodoItem[],
  entries: TodoAdvanceReminder[] | undefined,
  list: RefObject<HTMLDivElement | null>,
  deadlineOpen: boolean,
): TodoItem[] {
  const seen = useRef(new Map<number, TodoAdvanceReminder>());
  const pending = useMemo(() => {
    const active = new Map(todos.filter(todo => !todo.done).map(todo => [todo.id, todo.dueAt]));
    return new Map(entries?.filter(entry => active.get(entry.id) === entry.dueAt).map(entry => [entry.id, entry]));
  }, [entries, todos]);

  const ordered = useMemo(() => {
    return window.notchCandidate ? orderTodos(todos, Date.now(), pending) : todos;
  }, [pending, todos]);

  useEffect(() => {
    if (!window.notchCandidate) return;
    return useIslandStore.subscribe((current, previous) => {
      if (previous.state !== 'maxExpand' || previous.maxExpandTab !== 'todo' ||
          (current.state === 'maxExpand' && current.maxExpandTab === 'todo') || !seen.current.size) return;
      const entries = Array.from(seen.current.values(), ({ id, dueAt, lead }) => ({ id, dueAt, lead }));
      seen.current.clear();
      void window.notchCandidate.action('todo_advance_ack', { entries }).catch(() => {});
    });
  }, []);

  useEffect(() => {
    const body = list.current?.parentElement;
    if (!body || !pending.size || deadlineOpen) return;
    const observer = new IntersectionObserver(changes => {
      const current = useIslandStore.getState();
      if (current.state !== 'maxExpand' || current.maxExpandTab !== 'todo' || !body.isConnected) return;
      for (const change of changes) {
        if (change.intersectionRatio < 1) continue;
        const target = change.target as HTMLElement;
        const { x, y, width, height } = change.boundingClientRect;
        if (!target.contains(document.elementFromPoint(x + width / 2, y + height / 2))) continue;
        const reminder = pending.get(Number(target.parentElement?.dataset.todoReminderId));
        if (reminder) seen.current.set(reminder.id, reminder);
      }
    }, { root: body, threshold: 1 });
    body.querySelectorAll<HTMLElement>('[data-todo-reminder-id] > .notch-deadline-trigger').forEach(target => {
      if (pending.has(Number(target.parentElement?.dataset.todoReminderId))) observer.observe(target);
    });
    return () => observer.disconnect();
  }, [deadlineOpen, list, pending]);

  return ordered;
}
