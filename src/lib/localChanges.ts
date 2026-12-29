import { db, type SyncKind } from '@/db';
import type { Folder, StudySet } from '@/types';

// ============================================================
// Tells the stores that something in IndexedDB changed, in this tab (the sync
// engine) or in another one, so two open tabs never show or save old copies.
// ============================================================

export type LocalChange =
  | { kind: 'set'; id: string; value: StudySet | null }
  | { kind: 'folder'; id: string; value: Folder | null };

type Listener = (change: LocalChange) => void;

const listeners = new Set<Listener>();

const channel =
  typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('sf-local-changes');

export function onLocalChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tell other tabs only: this tab's store already has the change. */
export function announceChange(kind: SyncKind, id: string): void {
  channel?.postMessage({ kind, id });
}

export function emitLocalChange(change: LocalChange): void {
  for (const listener of listeners) listener(change);
  announceChange(change.kind, change.id);
}

if (channel) {
  channel.onmessage = (event: MessageEvent<{ kind: SyncKind; id: string }>) => {
    const { kind, id } = event.data;
    void (async () => {
      const change: LocalChange =
        kind === 'set'
          ? { kind, id, value: (await db.sets.get(id)) ?? null }
          : { kind, id, value: (await db.folders.get(id)) ?? null };
      for (const listener of listeners) listener(change);
    })();
  };
}
