import Dexie, { type Table } from 'dexie';
import type { StudySet, Folder, FolderItem, StudySession } from '@/types';
import { contentOf, type SetContent } from '@/lib/setMerge';

interface StudyFlowSettings {
  id?: number;
  [key: string]: unknown;
}

export type SyncKind = 'set' | 'folder';

/** What this device knows about the cloud copy of one set or folder. Kept in
 *  its own table so writing a stale set object can never overwrite it. */
export interface SyncMeta {
  /** `${kind}:${id}` */
  key: string;
  /** Cloud `updated_at` last seen or written; null when never confirmed.
   *  The item needs uploading whenever its `updatedAt` differs from this. */
  base: number | null;
  /** Content was edited since `base`, not only study progress. */
  contentDirty: boolean;
  /** Set content at `base`, for a three-way merge if the cloud moved on. */
  snapshot?: SetContent;
  /** The cloud row with this id belongs to a different account. */
  foreign?: boolean;
}

/** A cloud delete that has not been confirmed yet. */
export interface PendingDelete {
  key: string;
  kind: SyncKind;
  id: string;
  userId: string;
}

export type RecoveryReason = 'deleted' | 'duplicate' | 'conflict' | 'deleted-elsewhere';

/** Copy of a set taken before the app removed or replaced it. */
export interface RecoveryEntry {
  id?: number;
  setId: string;
  set: StudySet;
  reason: RecoveryReason;
  savedAt: number;
}

/** Where a set went when it had to be given a new id. */
export interface SetRedirect {
  oldId: string;
  newId: string;
}

class StudyFlowDB extends Dexie {
  sets!: Table<StudySet, string>;
  sessions!: Table<StudySession, number>;
  settings!: Table<StudyFlowSettings, number>;
  folders!: Table<Folder, string>;
  folderItems!: Table<FolderItem, string>;
  syncMeta!: Table<SyncMeta, string>;
  pendingDeletes!: Table<PendingDelete, string>;
  recovery!: Table<RecoveryEntry, number>;
  redirects!: Table<SetRedirect, string>;

  constructor() {
    super('StudyFlowDB');

    this.version(2).stores({
      sets: 'id, updatedAt, createdAt, folderId',
      sessions: '++id, setId, startedAt',
      settings: '++id',
      folders: 'id, userId, parentFolderId, updatedAt',
      folderItems: 'id, folderId, itemId',
    });

    this.version(3).stores({
      sets: 'id, updatedAt, createdAt, folderId',
      sessions: '++id, setId, startedAt',
      settings: '++id',
      folders: 'id, userId, parentFolderId, updatedAt, shareToken',
      folderItems: 'id, folderId, itemId',
    });

    // Only adds tables; existing sets and folders are untouched.
    this.version(4).stores({
      syncMeta: 'key',
      pendingDeletes: 'key, userId',
      recovery: '++id, setId, savedAt',
      redirects: 'oldId',
    });
  }
}

export const db = new StudyFlowDB();

export const itemKey = (kind: SyncKind, id: string): string => `${kind}:${id}`;

const emptyMeta = (key: string): SyncMeta => ({ key, base: null, contentDirty: false });

export async function getMeta(kind: SyncKind, id: string): Promise<SyncMeta> {
  const key = itemKey(kind, id);
  return (await db.syncMeta.get(key)) ?? emptyMeta(key);
}

// --- Sets ---

export async function getAllSets(): Promise<StudySet[]> {
  return db.sets.toArray();
}

export async function getSet(id: string): Promise<StudySet | undefined> {
  return db.sets.get(id);
}

/** Read-modify-write one set as a user change. `change` receives the stored
 *  copy and returns the new one, or null to leave everything alone.
 *  `updatedAt` always moves forward, even if this device's clock is behind. */
export async function changeSet(
  id: string,
  kind: 'content' | 'progress',
  change: (current: StudySet | undefined) => StudySet | null,
): Promise<StudySet | null> {
  return db.transaction('rw', db.sets, db.syncMeta, db.pendingDeletes, async () => {
    const current = await db.sets.get(id);
    const next = change(current);
    if (!next) return null;

    const meta = await getMeta('set', id);
    const saved: StudySet = {
      ...next,
      id,
      updatedAt: Math.max(next.updatedAt, (current?.updatedAt ?? 0) + 1, (meta.base ?? 0) + 1),
    };
    await db.sets.put(saved);

    if (kind === 'content') {
      const startsHere = !meta.contentDirty && meta.base !== null && current;
      await db.syncMeta.put({
        ...meta,
        contentDirty: true,
        snapshot: startsHere ? contentOf(current) : meta.snapshot,
      });
      await db.pendingDeletes.delete(meta.key);
    } else if (meta.base === null) {
      await db.syncMeta.put(meta);
    }
    return saved;
  });
}

// --- Folders ---

export async function getAllFolders(): Promise<Folder[]> {
  return db.folders.toArray();
}

export async function getFolder(id: string): Promise<Folder | undefined> {
  return db.folders.get(id);
}

export async function changeFolder(folder: Folder): Promise<Folder> {
  return db.transaction('rw', db.folders, db.syncMeta, db.pendingDeletes, async () => {
    const current = await db.folders.get(folder.id);
    const meta = await getMeta('folder', folder.id);
    const saved: Folder = {
      ...folder,
      updatedAt: Math.max(folder.updatedAt, (current?.updatedAt ?? 0) + 1, (meta.base ?? 0) + 1),
    };
    await db.folders.put(saved);
    await db.syncMeta.put({ ...meta, contentDirty: true });
    await db.pendingDeletes.delete(meta.key);
    return saved;
  });
}

// --- Removing ---

/** Remove an item from this device. With `cloudOwner`, also record that the
 *  cloud copy must be deleted; that survives reloads until it is confirmed. */
export async function removeLocal(
  kind: SyncKind,
  id: string,
  options: { cloudOwner?: string; reason?: RecoveryReason } = {},
): Promise<void> {
  const key = itemKey(kind, id);
  await db.transaction(
    'rw',
    [db.sets, db.folders, db.syncMeta, db.pendingDeletes, db.recovery],
    async () => {
      if (kind === 'set') {
        const set = await db.sets.get(id);
        if (set && set.cards.length > 0 && options.reason) {
          await db.recovery.add({ setId: id, set, reason: options.reason, savedAt: Date.now() });
        }
        await db.sets.delete(id);
      } else {
        await db.folders.delete(id);
      }
      await db.syncMeta.delete(key);
      if (options.cloudOwner) {
        await db.pendingDeletes.put({ key, kind, id, userId: options.cloudOwner });
      }
    },
  );
}

// --- Recovery ---

const RECOVERY_DAYS = 30;
const RECOVERY_MAX = 200;

export async function addRecovery(set: StudySet, reason: RecoveryReason): Promise<void> {
  await db.recovery.add({ setId: set.id, set, reason, savedAt: Date.now() });
}

export async function getRecovery(): Promise<RecoveryEntry[]> {
  return db.recovery.orderBy('savedAt').reverse().toArray();
}

export async function pruneRecovery(): Promise<void> {
  await db.recovery.where('savedAt').below(Date.now() - RECOVERY_DAYS * 86_400_000).delete();
  const extra = (await db.recovery.count()) - RECOVERY_MAX;
  if (extra > 0) await db.recovery.orderBy('savedAt').limit(extra).delete();
}

// --- Sessions ---

export async function logSession(session: StudySession): Promise<void> {
  await db.sessions.add(session);
}
