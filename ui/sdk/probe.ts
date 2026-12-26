export type ProbeState = 'compact' | 'expanded';
export interface ProbeInfo { platform: string; sandboxed: boolean; electron: string }
export interface ProbeSDK {
  info: ProbeInfo;
  hitArea: (area: {x: number; y: number; width: number; height: number; radius: number}) => void;
  onActivate: (callback: () => void) => () => void;
  animation: (data: {frames: number[]; reduced: boolean}) => void;
  state: (state: ProbeState) => void;
  metrics: (frames: number[]) => void;
  close: () => void;
}
declare global { interface Window { notchProbe: ProbeSDK } }
