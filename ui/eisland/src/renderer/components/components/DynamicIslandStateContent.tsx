/** Use the focused pages and the original eIsland sign-in flow. */
import { lazy, Suspense } from 'react';
import { FocusedContent } from '../focused/FocusedContent';
const Legacy = lazy(() => import('./LegacyIslandStateContent').then(m => ({ default:m.DynamicIslandStateContent })));
const marketAuthStates = new Set(['login','register','resetPassword','setPassword','bindOAuth','bindEmail']);
export function DynamicIslandStateContent(props: React.ComponentProps<typeof Legacy>) {
  return window.notchCandidate && !marketAuthStates.has(props.state)
    ? <FocusedContent state={props.state}/>
    : <Suspense fallback={null}><Legacy {...props}/></Suspense>;
}
