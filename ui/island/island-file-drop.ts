/* eIsland integration: GPL-3.0-or-later. Original authors JNTMTMTM and pyisland.com. */
/** @file island-file-drop.ts @description Keep native file drops alive across original island states and React mounts. @author Codex */
import type { CandidateSDK, Selection } from '../sdk/candidate';

interface DropState { selection: Selection | null; busy: boolean; dragging: boolean; offered: boolean; error: string }

/** Own one staging/send operation independently of the mounted application page. */
export class IslandFileDrop {
  private state: DropState = { selection: null, busy: false, dragging: false, offered: false, error: '' };
  private listeners = new Set<() => void>();
  private peer = '';
  getSnapshot = (): DropState => this.state;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(value: Partial<DropState>): void { this.state = { ...this.state, ...value }; for (const notify of this.listeners) notify(); }
  select = (selection: Selection | null): void => { this.update({ selection, error: '', offered: false }); };
  selectPeer = (peer: string): void => { this.peer = peer; };
  private failure(error?: string): void { this.update({ error: error && /^[a-z_]+$/.test(error) ? error : 'operation_failed' }); }

  /** Stage real File objects via the existing preload, then send only to an unambiguous device. */
  async receive(sdk: CandidateSDK, files: File[]): Promise<void> {
    if (this.state.busy) { this.failure('file_drop_busy'); return; }
    this.update({ busy: true, dragging: false, error: '', offered: false });
    try {
      if (!files.length || files.length > 64) { this.failure(files.length ? 'too_many_files' : 'empty_selection'); return; }
      const staged = await sdk.drop(files);
      if (!staged.ok) { this.failure(staged.error); return; }
      this.update({ selection: staged.result });
      await sdk.page('files');
      const status = await sdk.action<import('../sdk/candidate').CandidateState>('status');
      if (!status.ok) { this.failure(status.error); return; }
      const peers = status.result.peers;
      const target = peers.find(p => p.id === this.peer)?.id || (peers.length === 1 ? peers[0].id : '');
      if (target) await this.offer(sdk, target, staged.result);
    } catch { this.failure(); }
    finally { this.update({ busy: false }); }
  }

  private async offer(sdk: CandidateSDK, peer: string, selection: Selection): Promise<void> {
    const sent = await sdk.send(peer, selection.id);
    if (sent.ok) this.update({ selection: null, offered: true, error: '' });
    else this.failure(sent.error);
  }

  /** Manual selection and retry use the same state as drops; a failed offer retains its selection. */
  async send(sdk: CandidateSDK, peer: string): Promise<void> {
    if (this.state.busy || !this.state.selection || !peer) return;
    const selection = this.state.selection;
    this.update({ busy: true, error: '', offered: false });
    try { await this.offer(sdk, peer, selection); }
    catch { this.failure(); }
    finally { this.update({ busy: false }); }
  }

  /** Capture external Files in every original island state, leaving internal text/card drags untouched. */
  attach(target: Window, sdk: CandidateSDK, open: () => void, hold: (value: boolean) => void): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = (): void => { clearTimeout(timer); timer = undefined; this.update({ dragging: false }); };
    const unsubscribe = this.subscribe(() => hold(this.state.dragging || this.state.busy));
    const files = (event: DragEvent): boolean => !!event.dataTransfer && (Array.from(event.dataTransfer.types).includes('Files') || event.dataTransfer.files.length > 0);
    const hover = (event: DragEvent): void => {
      if (!files(event)) return;
      event.preventDefault(); event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = this.state.busy ? 'none' : 'copy';
      if (!this.state.dragging) { this.update({ dragging: true }); open(); }
      clearTimeout(timer); timer = setTimeout(release, 1500);
    };
    const leave = (event: DragEvent): void => { if (!event.relatedTarget) { clearTimeout(timer); timer = setTimeout(release, 100); } };
    const drop = (event: DragEvent): void => {
      if (!files(event)) return;
      event.preventDefault(); event.stopPropagation();
      const selected = Array.from(event.dataTransfer?.files || []);
      release(); open(); void this.receive(sdk, selected);
    };
    const escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') release(); };
    target.addEventListener('dragenter', hover, { capture: true }); target.addEventListener('dragover', hover, { capture: true });
    target.addEventListener('dragleave', leave, { capture: true }); target.addEventListener('drop', drop, { capture: true });
    target.addEventListener('dragend', release, { capture: true }); target.addEventListener('keydown', escape, { capture: true });
    return () => {
      target.removeEventListener('dragenter', hover, { capture: true }); target.removeEventListener('dragover', hover, { capture: true });
      target.removeEventListener('dragleave', leave, { capture: true }); target.removeEventListener('drop', drop, { capture: true });
      target.removeEventListener('dragend', release, { capture: true }); target.removeEventListener('keydown', escape, { capture: true });
      unsubscribe(); clearTimeout(timer); hold(false);
    };
  }
}

export const islandFileDrop = new IslandFileDrop();
