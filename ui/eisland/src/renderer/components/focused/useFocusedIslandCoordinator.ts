/** Use eIsland's original shell, background, animation and native hover geometry. */
import { useCallback, useEffect, useRef, useState } from 'react';
import useIslandStore from '../../store/isLandStore';
import type selectDynamicIslandState from '../utils/selectDynamicIslandState';
import { useDynamicIslandShell } from '../hooks/useDynamicIslandShell';
import { useIslandRuntimeRefs } from '../hooks/useIslandRuntimeRefs';
import { useIslandBackgroundMediaController } from '../hooks/useIslandBackgroundMediaController';
import { useIslandSettingsSync } from '../hooks/useIslandSettingsSync';
import { useIslandBackgroundVideoSync } from '../hooks/useIslandBackgroundVideoSync';
import { useIslandHoverInteraction } from '../hooks/useIslandHoverInteraction';
import { useIslandShellPresentation } from '../hooks/useIslandShellPresentation';
import { useIslandDrag } from '../hooks/useIslandDrag';
import { useNavLayout } from '../states/maxExpand/hooks/useNavLayout';
import { useNotchShare } from '../states/maxExpand/components/notchShare/useNotchShare';
import { lastVisiblePage } from './pageLayout';
import { hasOpenIslandSelect } from '../config/dynamicIslandWindowUtils';
import { openSiteSection } from './monitorNavigation';

export function useFocusedIslandCoordinator({ store, language }: { store: ReturnType<typeof selectDynamicIslandState>; language?: string; t: unknown }) {
  const [side, setSide] = useState('top');
  const { navLayoutConfig } = useNavLayout();
  const { state: candidate } = useNotchShare();
  const reminderPending = Boolean(candidate?.desktop?.advanceReminders?.length);
  const sitePending = Boolean(candidate?.websiteManualTasks?.some(task => task.attention));
  const todoPage = useIslandStore(state => state.state === 'maxExpand' && state.maxExpandTab === 'todo');
  useEffect(() => {
    let active = true;
    let frame = 0;
    const { dataset } = document.documentElement;
    const apply = (value: unknown): void => {
      const side = value === 'left' || value === 'right' || value === 'floating' ? value : 'top';
      if (dataset.notchDock !== side) {
        // The native window has already moved to its new edge.
        dataset.notchDockSwitch = 'true';
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => { delete dataset.notchDockSwitch; });
        });
      }
      dataset.notchDock = side;
      setSide(side);
    };
    const unsubscribe = window.api.onSettingsChanged((key, value) => {
      if (key === 'store:notch-side-dock') apply((value as { side?: string })?.side);
    });
    void window.api.getWindowDock().then(side => {
      if (!active) return;
      apply(side);
      const state = useIslandStore.getState();
      if (state.state === 'idle') state.setIdle(true);
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      delete dataset.notchDockSwitch;
      unsubscribe();
    };
  }, []);
  const refs = useIslandRuntimeRefs({ setNotification:store.setNotification });
  const media = useIslandBackgroundMediaController();
  useIslandSettingsSync({ language, ...refs, ...media });
  useIslandBackgroundVideoSync(media);
  const hoverOnly = useRef(false), leaveAlways = useRef(true), noCli = useRef(false);
  const open = useCallback(() => {
    const current = useIslandStore.getState();
    if (current.state === 'idle' && sitePending) {
      openSiteSection('requests');
      return;
    }
    current.setMaxExpandTab(current.state === 'idle' && reminderPending ? 'todo' : lastVisiblePage(navLayoutConfig));
    current.setMaxExpand();
  }, [navLayoutConfig, reminderPending, sitePending]);
  const shell = useDynamicIslandShell({ ...store, ...refs, setHover:open, setExpanded:open,
    hasActiveCliSessionRef:noCli, idleClickExpandRef:hoverOnly, forceClickToHover:false });
  useIslandHoverInteraction({ ...store, ...refs, setHover:open,
    idleClickExpandRef:hoverOnly, maxExpandLeaveIdleRef:leaveAlways, expandLeaveIdleRef:leaveAlways, forceClickToHover:false,
    enterDelayMs: side === 'top' && store.state === 'idle' ? 140 : 0 });
  const presentation = useIslandShellPresentation({ ...store, ...shell });
  const { wrapClick } = useIslandDrag({ shapeMode:store.shapeMode, state:store.state, positionLockedRef:refs.positionLockedRef });
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || event.key !== 'Escape') return;
      if (hasOpenIslandSelect() || document.activeElement?.matches('select') || document.querySelector('[role=dialog],.notch-todo-reminder')) return;
      useIslandStore.getState().setIdle(true);
    };
    window.addEventListener('keydown',escape);
    return () => window.removeEventListener('keydown',escape);
  }, []);
  return { ...media, ...presentation, shellClassName:`${presentation.shellClassName} notch-side-${side}${todoPage ? ' notch-todo-page' : ''}`,
    handleIslandClick:wrapClick(shell.handleIslandClick), todoReminder:{ pending:reminderPending||sitePending, sitePending, open } };
}
