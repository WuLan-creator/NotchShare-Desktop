/* eIsland - https://github.com/JNTMTMTM/eIsland
 * Copyright (C) 2026 JNTMTMTM and pyisland.com. GPL-3.0-or-later.
 */
/** @file focusedAssistant.test.tsx @description Verify notification navigation across collapse and remount. @author Codex */
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import { lifecycleHooks } from '../../components/test/contentLifecycleHarness';
import { hookMocks } from '../../test/elementHarness';
import { resetBrowser, renderWithHooks, runEffects, unmountHooks } from '../../states/register/hooks/test/authHookHarness';
const model=vi.hoisted(()=>({state:{modules:{focusRequest:2,urgent:1,items:[],views:{}}},report:vi.fn()}));
vi.mock('react',async load=>({...await load<typeof import('react')>(),...hookMocks,...lifecycleHooks}));
vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string)=>key})}));
vi.mock('../../states/maxExpand/components/notchShare/useNotchShare',()=>({useNotchShare:()=>model}));
let Component:typeof import('../FocusedAssistant')['default'];
beforeEach(async()=>{
  vi.resetModules();resetBrowser();
  Object.assign(document,{documentElement:{dataset:{}}});
  model.state.modules.focusRequest=2;model.state.modules.urgent=1;
  Component=(await import('../FocusedAssistant')).default;
});
afterEach(()=>unmountHooks());
function buttons(node:ReactNode):ReactElement<Record<string,unknown>>[]{
  if(!node||typeof node!=='object')return [];
  if(Array.isArray(node))return node.flatMap(buttons);
  const element=node as ReactElement<Record<string,unknown>>;
  if(element.props?.['data-assistant-tab'])return [element];
  return buttons(element.props?.children as ReactNode);
}
function render(){
  const tree=renderWithHooks(()=>Component());runEffects();
  return buttons(tree);
}
it('chat has only manual chat and model settings, even with pending site notifications',()=>{
  render();
  let nav=render();
  expect(nav.map(b=>b.props['data-assistant-tab'])).toEqual(['chat','models']);
  (nav.find(b=>b.props['data-assistant-tab']==='chat')!.props.onClick as ()=>void)();
  nav=render();
  expect(nav.find(b=>b.props['aria-current']==='page')?.props['data-assistant-tab']).toBe('chat');
  unmountHooks();
  render();nav=render();
  expect(nav.find(b=>b.props['aria-current']==='page')?.props['data-assistant-tab']).toBe('chat');
  model.state.modules.focusRequest=3;
  render();nav=render();
  expect(nav.find(b=>b.props['aria-current']==='page')?.props['data-assistant-tab']).toBe('chat');
});
