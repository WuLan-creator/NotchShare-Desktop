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
 * @file TodoItem.tsx
 * @description 待办条目组件：标题行 + 展开详情（描述编辑、子任务列表）。
 * @author 鸡哥
 */

import { useId, type CSSProperties, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { SvgIcon } from '../../../../../../utils/SvgIcon';
import { PRIORITIES, SIZES } from '../config/todoConfig';
import type { TodoItemProps } from '../types/todoTypes';
import { formatCreatedTime, formatTodoDeadline } from '../utils/todoUtils';
import { TodoSubItem } from './TodoSubItem';
import { TodoTitleInput } from './TodoTitleInput';
import { TodoScheduleEditor } from './TodoScheduleEditor';

/**
 * 待办条目
 * @description 显示单条待办的标题行，展开后可编辑描述和管理子任务
 */
export function TodoItem({
  todo, todos, isExpanded,
  subInput, setSubInput, subPriority, setSubPriority, subSize, setSubSize, subInputRef,
  onToggleDone, onRemove, onToggleExpand, onSaveTitle, onSaveSubTitle, onSaveDesc, onSetDueDate, onEditReminder,
  onAddSubTodo, onToggleSubDone, onRemoveSubTodo,
}: TodoItemProps): ReactElement {
  const { t } = useTranslation();
  const detailId = useId();
  const subs = todo.subTodos ?? [];
  const subDone = subs.filter(s => s.done).length;
  const deadline = onEditReminder ? formatTodoDeadline(todo) : '';
  const titleEditor = (
    <TodoTitleInput
      className="expand-todo-text"
      text={todo.text}
      label={t('todo.editTitle')}
      onSave={(text) => onSaveTitle(todo.id, text)}
    />
  );
  const deleteButton = (
    <button
      className="expand-todo-delete"
      type="button"
      title={t('todo.delete')}
      onClick={(e) => { e.stopPropagation(); onRemove(todo.id); }}
      aria-label={t('todo.delete', { defaultValue: '删除' })}
    >
      <img className="expand-todo-delete-icon-img" src={SvgIcon.DELETE} alt="" draggable={false} />
    </button>
  );

  return (
    <div className={`expand-todo-item ${todo.done ? 'done' : ''} ${isExpanded ? 'expanded' : ''}`}>
      {/* 标题行 */}
      <div className="expand-todo-row">
        <button
          className="expand-todo-check"
          onClick={(e) => { e.stopPropagation(); onToggleDone(todo.id); }}
          aria-pressed={todo.done}
          aria-label={todo.done
            ? t('todo.markUndone', { defaultValue: '标记未完成' })
            : t('todo.markDone', { defaultValue: '标记完成' })}
        >
          {todo.done ? '✓' : ''}
        </button>
        {onEditReminder ? (
          <div className="expand-todo-summary notch-todo-summary" data-todo-reminder-id={todo.id}>
            <button type="button" className="expand-todo-text notch-todo-title" data-todo-expand
              aria-expanded={isExpanded} aria-controls={detailId} onClick={() => onToggleExpand(todo.id)}>
              {todo.text}
            </button>
            {deadline && (
              <button type="button" className="expand-todo-deadline-badge notch-deadline-trigger"
                title={t('notchDeadline.edit')} aria-label={`${t('notchDeadline.edit')} ${deadline}`} aria-haspopup="dialog"
                onClick={() => onEditReminder(todo.id)}>
                {deadline}
              </button>
            )}
          </div>
        ) : (
          <div
            className="expand-todo-body"
            role="button"
            tabIndex={0}
            aria-label={t(isExpanded ? 'todo.collapse' : 'todo.expand')}
            aria-expanded={isExpanded}
            aria-controls={detailId}
            onClick={() => onToggleExpand(todo.id)}
            onKeyDown={(e) => {
              if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                onToggleExpand(todo.id);
              }
            }}
          >
            <span className="expand-todo-summary">
              {titleEditor}
              {todo.priority && (
                <span
                  className="expand-todo-priority-badge"
                  style={{ '--tag-color': PRIORITIES.find(p => p.value === todo.priority)?.color } as CSSProperties}
                >
                  {todo.priority}
                </span>
              )}
              {todo.size && (
                <span
                  className="expand-todo-size-badge"
                  style={{ '--tag-color': SIZES.find(s => s.value === todo.size)?.color } as CSSProperties}
                >
                  {todo.size}
                </span>
              )}
              {subs.length > 0 && (
                <span className="expand-todo-progress-wrap">
                  <span className="expand-todo-progress-bar">
                    <span className="expand-todo-progress-fill" style={{ width: `${subs.length > 0 ? (subDone / subs.length) * 100 : 0}%` }} />
                  </span>
                  <span className="expand-todo-progress-label">{subDone}/{subs.length}</span>
                </span>
              )}
              {todo.dueDate && <span className="expand-todo-deadline-badge">{t('todo.deadline')} {todo.dueDate}</span>}
              <span className="expand-todo-time">{formatCreatedTime(todo.createdAt ?? todo.id)}</span>
            </span>
            {todo.description && (
              <span className="expand-todo-desc-preview" aria-hidden={isExpanded} title={todo.description}>{todo.description}</span>
            )}
          </div>
        )}
        {!onEditReminder && deleteButton}
      </div>

      {/* 保留详情节点以播放收起动画，折叠时禁用交互并释放共享输入框引用。 */}
      <div
        id={detailId}
        className="expand-todo-collapse"
        aria-hidden={!isExpanded}
        inert={!isExpanded}
      >
        <div className="expand-todo-collapse-inner">
          {(!onEditReminder || isExpanded) && <div className="expand-todo-detail" onClick={(e) => e.stopPropagation()}>
            {onEditReminder && (
              <div className="notch-todo-detail-actions">
                {titleEditor}
                {!deadline && <button type="button" className="notch-deadline-trigger"
                  onClick={() => onEditReminder(todo.id)} aria-haspopup="dialog">
                  {t('notchDeadline.edit')}
                </button>}
                {deleteButton}
              </div>
            )}
            {/* 描述区域 */}
            <TodoScheduleEditor
              todo={todo}
              todos={todos}
              onSaveDesc={onSaveDesc}
              onSetDueDate={onSetDueDate}
            />

            {/* 子待办区域 */}
            <div className="expand-todo-subs">
              {/* 添加子待办 */}
              <div className="expand-todo-sub-add">
                <input
                  ref={isExpanded ? subInputRef : undefined}
                  className="expand-todo-sub-input"
                  type="text"
                  placeholder={t('todo.addSubPlaceholder', { defaultValue: '添加子任务...' })}
                  aria-label={t('todo.addSubPlaceholder')}
                  value={subInput}
                  onChange={(e) => setSubInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter') { e.preventDefault(); onAddSubTodo(todo.id); }
                  }}
                />
                <div className="expand-todo-selector">
                  {PRIORITIES.map(p => (
                    <button
                      key={p.value}
                      className={`expand-todo-tag ${subPriority === p.value ? 'active' : ''}`}
                      style={{ '--tag-color': p.color } as CSSProperties}
                      onClick={() => setSubPriority(subPriority === p.value ? undefined : p.value)}
                      aria-pressed={subPriority === p.value}
                      title={t('todo.priorityTitle', { label: p.label })}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="expand-todo-selector">
                  {SIZES.map(s => (
                    <button
                      key={s.value}
                      className={`expand-todo-tag size ${subSize === s.value ? 'active' : ''}`}
                      style={{ '--tag-color': s.color } as CSSProperties}
                      onClick={() => setSubSize(subSize === s.value ? undefined : s.value)}
                      aria-pressed={subSize === s.value}
                      title={t('todo.sizeTitle', { label: s.label })}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
                <button className="expand-todo-sub-add-btn" disabled={!subInput.trim()} onClick={() => onAddSubTodo(todo.id)}>{t('todo.add')}</button>
              </div>
              {subs.length > 0 && (
                <div className="expand-todo-sub-list">
                  <div className="expand-todo-subs-header">{t('todo.subtasks')}</div>
                  {subs.map(sub => (
                    <TodoSubItem
                      key={sub.id}
                      sub={sub}
                      parentId={todo.id}
                      onToggleSubDone={onToggleSubDone}
                      onRemoveSubTodo={onRemoveSubTodo}
                      onSaveSubTitle={onSaveSubTitle}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>}
        </div>
      </div>
    </div>
  );
}
