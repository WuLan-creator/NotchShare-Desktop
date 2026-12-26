/* eIsland https://github.com/JNTMTMTM/eIsland
 * Copyright (C) 2026 NotchShare contributors. GPL-3.0-or-later.
 */
/** @file TodoReminderCalendar.tsx
 * @description Overview of scheduled reminders using the existing calendar styles.
 * @author NotchShare contributors
 */
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TodoItem } from '../types/todoTypes';
import { formatTodoDate, getTodoMonthWeeks } from '../utils/todoCalendarUtils';

/** The month grid highlights reminder dates. Its agenda opens the existing editor. */
export function TodoReminderCalendar({ todos, edit }: { todos: TodoItem[]; edit: (id: number) => void }) {
  const { t, i18n } = useTranslation();
  const [date, setDate] = useState(() => new Date());
  const selected = formatTodoDate(date);
  const today = formatTodoDate(new Date());
  const weeks = getTodoMonthWeeks(date);
  const days = useMemo(() => {
    const index = new Map<string, (TodoItem & { dueAt: number })[]>();
    for (const todo of todos) {
      if (typeof todo.dueAt !== 'number' || !Number.isFinite(todo.dueAt)) continue;
      const key = formatTodoDate(new Date(todo.dueAt));
      const rows = index.get(key) ?? [];
      rows.push({ ...todo, dueAt: todo.dueAt });
      index.set(key, rows);
    }
    return index;
  }, [todos]);
  const agenda = [...(days.get(selected) ?? [])].sort((a,b) => a.dueAt - b.dueAt);
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' });
  const hour = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  const moveMonth = (step: number) => setDate(new Date(date.getFullYear(), date.getMonth() + step, 1));
  return <section className="expand-todo-calendar notch-reminder-calendar" aria-label={t('notchDeadline.calendar')}>
    <div className="expand-todo-calendar-nav">
      <button type="button" aria-label={t('todo.previousMonth')} onClick={() => moveMonth(-1)}>‹</button>
      <strong aria-live="polite">{date.toLocaleDateString(locale, { year: 'numeric', month: 'long' })}</strong>
      <button type="button" aria-label={t('todo.nextMonth')} onClick={() => moveMonth(1)}>›</button>
    </div>
    <div className="expand-todo-calendar-weekdays">{weeks[0].map(day => <span key={day.getDay()}>{weekday.format(day)}</span>)}</div>
    {weeks.map(week => <div className="expand-todo-calendar-days" key={formatTodoDate(week[0])}>
      {week.map(day => {
        const key = formatTodoDate(day);
        const count = days.get(key)?.length ?? 0;
        const className = 'expand-todo-calendar-day' + (day.getMonth() !== date.getMonth() ? ' outside' : '') + (key === today ? ' today' : '');
        return <button type="button" key={key} aria-label={t('notchDeadline.dayCount', { date: key, count })}
          aria-pressed={selected === key} aria-current={key === today ? 'date' : undefined} className={className} onClick={() => setDate(day)}>
          {day.getDate()}{count > 0 && <span className="notch-calendar-dot" aria-hidden="true"/>}
        </button>;
      })}
    </div>)}
    <div className="notch-calendar-agenda settings-scrollbar-thin">
      <strong>{date.toLocaleDateString(locale, { month: 'short', day: 'numeric', weekday: 'short' })}</strong>
      {agenda.length ? agenda.map(todo => <button type="button" key={todo.id} className={todo.done ? 'notch-task-done' : undefined} onClick={() => edit(todo.id)}>
        <time>{hour.format(todo.dueAt)}</time><span>{todo.text}</span>
      </button>) : <small>{t('notchDeadline.emptyDay')}</small>}
    </div>
  </section>;
}
