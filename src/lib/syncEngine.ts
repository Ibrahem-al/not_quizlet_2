import { create } from 'zustand';
import type { Folder, StudySet } from '@/types';
import {
  addRecovery,
  changeSet,
  db,
  getMeta,
  itemKey,
  pruneRecovery,
  removeLocal,
  type SyncKind,
} from '@/db';
import {
  assertSession,
  CloudSyncError,
  deleteCloudRow,
  fetchCloudFolders,
  fetchCloudSets,
  fetchSetManifest,
  getSyncErrorMessage,
  prepareSetForCloudSync,
  writeCloudFolder,
  writeCloudSet,
} from '@/lib/cloudSync';
import { isLazyImageMigrationEnabled, isStorageImageUploadsEnabled } from '@/lib/featureFlags';
import { emitLocalChange } from '@/lib/localChanges';
import { contentOf, planCleanup, reconcileSet } from '@/lib/setMerge';
import { isSupabaseConfigured } from '@/lib/supabase';
import { generateId } from '@/lib/utils';
import { useAuthStore } from '@/stores/useAuthStore';

// ============================================================
// Keeps IndexedDB and Supabase in step.
//
// IndexedDB is always written first and is the only source for uploads: the
// queue holds item keys, not copies, so what is sent is what is stored right
// now. An item needs uploading whenever its `updatedAt` differs from the
// cloud version recorded in `syncMeta`, so nothing is forgotten if the tab
// closes. Work on one item runs strictly one step at a time.
// ============================================================

export type SyncState = 'idle' | 'syncing' | 'error' | 'offline';

interface SyncStatusStore {
  state: SyncState;
  /** Items waiting or uploading (waiting ones may sit up to 30s to coalesce). */
  pending: number;
  /** Items being sent right now. */
  uploading: number;
  lastSyncedAt: number | null;
  lastError: string | null;
  /** Message per item key (`set:<id>`) that is failing. */
  itemErrors: Record<string, string>;
}

export const useSyncStatusStore = create<SyncStatusStore>(() => ({
  state: 'idle',
  pending: 0,
  uploading: 0,
  lastSyncedAt: null,
  lastError: null,
  itemErrors: {},
}));

/** The device saves at once; this only spaces out uploads while someone is
 *  typing. Leaving or hiding the page sends whatever is waiting. */
const COALESCE_MS = 5000;
/** Study progress rewrites the whole set row after every answer, so it waits
 *  much longer: about one upload per 30s of studying instead of one each. */
const BACKGROUND_COALESCE_MS = 30_000;
const MAX_BACKOFF_MS = 60_000;
/** Failures before the header shows a problem instead of "uploading". */
const QUIET_FAILURES = 3;

const timers = new Map<string, { handle: ReturnType<typeof setTimeout>; due: number }>();
const failures = new Map<string, number>();
const errors = new Map<string, string>();
/** Tail of the work chain per item. */
const chains = new Map<string, Promise<unknown>>();
/** Items whose turn came while offline. */
const waitingForNetwork = new Set<string>();
let uploading = 0;

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
const currentUserId = () => useAuthStore.getState().user?.id ?? null;

function reportStatus(extra: Partial<SyncStatusStore> = {}): void {
  const pending = timers.size + waitingForNetwork.size + uploading;
  const lastError = [...errors.values()].at(-1) ?? null;
  useSyncStatusStore.setState({
    pending,
    uploading,
    lastError,
    itemErrors: Object.fromEntries(errors),
    state:
      isOffline() ? 'offline' : lastError ? 'error' : pending > 0 ? 'syncing' : 'idle',
    ...extra,
  });
}

// ------------------------------------------------------------
// Scheduling
// ------------------------------------------------------------

/** An upload already due sooner is left alone, so a slow background write
 *  never delays an edit and steady typing still uploads regularly. */
function schedule(key: string, delay: number): void {
  const due = Date.now() + delay;
  const existing = timers.get(key);
  if (existing) {
    if (existing.due <= due) return;
    clearTimeout(existing.handle);
  }
  const handle = setTimeout(() => {
    timers.delete(key);
    if (isOffline()) {
      waitingForNetwork.add(key);
      reportStatus();
      return; // sent by the 'online' listener
    }
    void runKey(key).catch(() => {});
  }, delay);
  timers.set(key, { due, handle });
}

export interface QueueOptions {
  /** Study progress: coalesce for 30s instead of 5s. */
  background?: boolean;
}

export function queueSync(kind: SyncKind, id: string, options?: QueueOptions): void {
  if (!isSupabaseConfigured() || !currentUserId()) return;
  const key = itemKey(kind, id);
  if (!options?.background) failures.delete(key);
  schedule(key, options?.background ? BACKGROUND_COALESCE_MS : COALESCE_MS);
  reportStatus();
}

/** Upload one item now and wait for it. Throws if it could not be saved.
 *  Returns the item's id, which differs when `claim` had to give the set a
 *  new one (see claimForeignSet). */
export async function syncNow(kind: SyncKind, id: string, claim = false): Promise<string> {
  const key = itemKey(kind, id);
  const timer = timers.get(key);
  if (timer) {
    clearTimeout(timer.handle);
    timers.delete(key);
  }
  return runKey(key, claim);
}

/** One step at a time per item, across tabs too where the browser can. */
function serialize<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = () =>
    typeof navigator !== 'undefined' && navigator.locks
      ? (navigator.locks.request(`sf-sync:${key}`, work) as Promise<T>)
      : work();
  const previous = chains.get(key) ?? Promise.resolve();
  const next = previous.then(run, run);
  const settled = next.catch(() => {});
  chains.set(key, settled);
  void settled.then(() => {
    if (chains.get(key) === settled) chains.delete(key);
  });
  return next;
}

async function runKey(key: string, claim = false): Promise<string> {
  const [kind, id] = [key.slice(0, key.indexOf(':')) as SyncKind, key.slice(key.indexOf(':') + 1)];
  const userId = currentUserId();
  if (!userId) {
    reportStatus();
    throw new CloudSyncError('auth', 'Sign in to save online.');
  }

  uploading += 1;
  reportStatus();
  try {
    const finalId = await serialize(key, async () => {
      await assertSession(userId);
      const pendingDelete = await db.pendingDeletes.get(key);
      if (pendingDelete) {
        if (pendingDelete.userId === userId) {
          await deleteCloudRow(kind, id);
          await db.pendingDeletes.delete(key);
        }
        return id;
      }
      return kind === 'set' ? pushSet(id, userId, claim) : pushFolder(id, userId);
    });
    failures.delete(key);
    errors.delete(key);
    uploading -= 1;
    reportStatus({ lastSyncedAt: Date.now() });
    return finalId;
  } catch (error) {
    uploading -= 1;
    const attempt = (failures.get(key) ?? 0) + 1;
    failures.set(key, attempt);
    const code = error instanceof CloudSyncError ? error.code : 'unknown';
    // Retrying cannot fix these; the next edit, sign-in or click tries again.
    const permanent = ['payload_too_large', 'validation', 'permission', 'auth'].includes(code);
    if (permanent || attempt > QUIET_FAILURES) {
      const title =
        kind === 'set' ? (await db.sets.get(id))?.title : (await db.folders.get(id))?.name;
      errors.set(key, getSyncErrorMessage(error, title));
    }
    if (!permanent) schedule(key, Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt));
    reportStatus();
    throw error;
  }
}

/** Send everything waiting, and retry whatever failed. */
export function flushSyncQueue(): void {
  const keys = new Set([...timers.keys(), ...waitingForNetwork, ...errors.keys()]);
  waitingForNetwork.clear();
  for (const key of keys) {
    failures.delete(key);
    schedule(key, 0);
  }
  reportStatus();
}

/** Queue whatever this device has not sent yet, e.g. from before a restart.
 *  Unlike a pull this works while the server is unreachable, and the normal
 *  retries then send it as soon as the server answers again. */
export async function queueUnsent(userId: string): Promise<void> {
  for (const { key, base, foreign } of await db.syncMeta.toArray()) {
    if (foreign) continue;
    const at = key.indexOf(':');
    const table = key.slice(0, at) === 'set' ? db.sets : db.folders;
    const item = await table.get(key.slice(at + 1));
    if (item?.userId === userId && item.updatedAt !== base) schedule(key, COALESCE_MS);
  }
  await queuePendingDeletes('set', userId);
  await queuePendingDeletes('folder', userId);
  reportStatus();
}

/** Wait for queued uploads before signing out. Gives up quietly after
 *  `timeoutMs`: unsent edits stay on the device and go up at next sign-in. */
export async function drainSyncQueue(timeoutMs = 5000): Promise<void> {
  if (isOffline()) return;
  const work = [...timers.keys()].map((key) => {
    const at = key.indexOf(':');
    return syncNow(key.slice(0, at) as SyncKind, key.slice(at + 1)).catch(() => {});
  });
  await Promise.race([
    Promise.all([...work, ...chains.values()]),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

/** Forget timers and errors, e.g. when the account changes. */
export function resetSyncQueue(): void {
  for (const { handle } of timers.values()) clearTimeout(handle);
  timers.clear();
  waitingForNetwork.clear();
  failures.clear();
  errors.clear();
  reportStatus();
}

// ------------------------------------------------------------
// Sets: upload
// ------------------------------------------------------------

const MAX_CONFLICT_ROUNDS = 4;

async function pushSet(id: string, userId: string, claim: boolean): Promise<string> {
  for (let round = 0; round < MAX_CONFLICT_ROUNDS; round += 1) {
    const set = await db.sets.get(id);
    if (!set) return id;
    if (set.userId && set.userId !== userId) return id;

    const meta = await getMeta('set', id);
    if (meta.foreign) {
      if (!claim && !meta.contentDirty) return id;
      return claimForeignSet(set, userId);
    }
    if (meta.base === set.updatedAt) return id;

    const prepared = await prepareSetForCloudSync({ ...set, userId });
    if (prepared.cards !== set.cards) {
      // Keep the uploaded image addresses now, so a retry sends the same row.
      await db.transaction('rw', db.sets, async () => {
        const current = await db.sets.get(id);
        if (current?.updatedAt === set.updatedAt) {
          await db.sets.put({ ...current, cards: prepared.cards });
        }
      });
    }
    const result = await writeCloudSet(prepared, meta.base);

    if (result.status === 'ok') {
      const again = await commitSetUpload(set, prepared, userId);
      if (!again) return id;
      continue;
    }
    if (result.status === 'conflict') {
      await applyCloudSet(result.cloud);
      continue;
    }
    if (result.status === 'missing') {
      if (!meta.contentDirty) {
        // Deleted on another device, and only studied here since.
        await removeLocal('set', id, { reason: 'deleted-elsewhere' });
        emitLocalChange({ kind: 'set', id, value: null });
        return id;
      }
      await db.syncMeta.put({ ...meta, base: null, snapshot: undefined });
      continue;
    }

    // Another account owns this id. Leave the set on the device untouched
    // until the user edits or shares it, then make it theirs.
    await db.syncMeta.put({ ...meta, foreign: true });
  }
  // Still changing under us; the retry timer carries on from here.
  throw new CloudSyncError('network', 'The set kept changing while it was being saved.');
}

/** Record a finished upload. True when the set was edited meanwhile and has
 *  to go up again. */
async function commitSetUpload(
  sent: StudySet,
  prepared: StudySet,
  userId: string,
): Promise<boolean> {
  const outcome = await db.transaction('rw', db.sets, db.syncMeta, async () => {
    const current = await db.sets.get(sent.id);
    // Deleted while uploading: the pending delete runs next.
    if (!current) return null;
    const unchanged = current.updatedAt === sent.updatedAt;
    // `prepared` has inline images replaced by their Storage address.
    const next: StudySet = unchanged
      ? { ...prepared, userId, shareToken: current.shareToken }
      : { ...current, userId };
    await db.sets.put(next);
    await db.syncMeta.put({
      key: itemKey('set', sent.id),
      base: sent.updatedAt,
      contentDirty: !unchanged,
      snapshot: unchanged ? undefined : contentOf(sent),
    });
    return { next, unchanged };
  });
  if (!outcome) return false;
  emitLocalChange({ kind: 'set', id: sent.id, value: outcome.next });
  return !outcome.unchanged;
}

/** Give a set whose id belongs to another account a new id in this one. Same
 *  title, same cards, and the old local entry is replaced, so the user sees
 *  one set before and after. */
async function claimForeignSet(set: StudySet, userId: string): Promise<string> {
  const newId = generateId();
  const claimed: StudySet = { ...set, id: newId, userId, shareToken: undefined };
  await db.transaction('rw', db.sets, db.syncMeta, db.redirects, async () => {
    await db.sets.put(claimed);
    await db.syncMeta.put({ key: itemKey('set', newId), base: null, contentDirty: true });
    await db.sets.delete(set.id);
    await db.syncMeta.delete(itemKey('set', set.id));
    await db.redirects.put({ oldId: set.id, newId });
  });
  emitLocalChange({ kind: 'set', id: newId, value: claimed });
  emitLocalChange({ kind: 'set', id: set.id, value: null });
  return pushSet(newId, userId, false);
}

/** The id a set has now, following claimForeignSet. */
export async function resolveSetId(id: string): Promise<string> {
  let current = id;
  for (let hops = 0; hops < 5; hops += 1) {
    const redirect = await db.redirects.get(current);
    if (!redirect) return current;
    current = redirect.newId;
  }
  return current;
}

// ------------------------------------------------------------
// Sets: download
// ------------------------------------------------------------

/** Fold a cloud copy into the local one. True when the result must go up. */
async function applyCloudSet(cloud: StudySet): Promise<boolean> {
  const result = await db.transaction(
    'rw',
    [db.sets, db.syncMeta, db.recovery, db.pendingDeletes],
    async () => {
      const key = itemKey('set', cloud.id);
      if (await db.pendingDeletes.get(key)) return null;
      const local = await db.sets.get(cloud.id);
      const meta = await getMeta('set', cloud.id);
      const next = reconcileSet(local, meta, cloud);
      if (next.replaced) await addRecovery(next.replaced, 'conflict');
      await db.sets.put({ ...next.set, hiddenReason: undefined });
      await db.syncMeta.put({
        key,
        base: cloud.updatedAt,
        contentDirty: next.contentDirty,
        snapshot: next.contentDirty ? contentOf(cloud) : undefined,
      });
      return next;
    },
  );
  if (!result) return false;
  emitLocalChange({ kind: 'set', id: cloud.id, value: result.set });
  return result.dirty;
}

/** Bring this device up to date with the user's sets. */
export async function pullSets(userId: string): Promise<void> {
  await assertSession(userId);
  await queuePendingDeletes('set', userId);

  // Taken before asking the cloud: a set uploaded while the list is on its
  // way must not look like one that was deleted elsewhere.
  const confirmedBefore = new Set(
    (await db.syncMeta.toArray()).filter((m) => m.base !== null).map((m) => m.key),
  );
  const manifest = await fetchSetManifest(userId);
  await assertSession(userId);

  const deleting = new Set((await db.pendingDeletes.toArray()).map((d) => d.key));
  const [locals, metas] = await Promise.all([db.sets.toArray(), db.syncMeta.toArray()]);
  const localById = new Map(locals.map((s) => [s.id, s]));
  const metaByKey = new Map(metas.map((m) => [m.key, m]));

  const changedInCloud: string[] = [];
  for (const row of manifest) {
    const key = itemKey('set', row.id);
    if (deleting.has(key)) continue;
    const local = localById.get(row.id);
    let base = metaByKey.get(key)?.base ?? null;
    if (local && base === null && local.updatedAt === row.updated_at) {
      // Saved by an older version of the app and already in step.
      base = row.updated_at;
      await db.syncMeta.put({ key, base, contentDirty: false });
    }
    if (!local || base !== row.updated_at) {
      changedInCloud.push(row.id);
      continue;
    }
    const shareToken = row.share_token ?? undefined;
    if (local.shareToken !== shareToken || local.userId !== userId || local.hiddenReason) {
      await patchSet(row.id, { shareToken, userId, hiddenReason: undefined });
    }
    if (local.updatedAt !== base) schedule(key, 0);
  }

  // Small batches so the library fills in as it downloads.
  for (let i = 0; i < changedInCloud.length; i += 25) {
    for (const cloud of await fetchCloudSets(changedInCloud.slice(i, i + 25))) {
      if (await applyCloudSet(cloud)) schedule(itemKey('set', cloud.id), 0);
    }
  }

  const inCloud = new Set(manifest.map((r) => r.id));
  const missing = locals.filter(
    (s) => !inCloud.has(s.id) && (!s.userId || s.userId === userId),
  );
  const goneElsewhere = missing.filter((s) => {
    const meta = metaByKey.get(itemKey('set', s.id));
    return meta && confirmedBefore.has(meta.key) && !meta.contentDirty && !meta.foreign;
  });
  if (goneElsewhere.length > 0) await assertSession(userId, true);
  const gone = new Set(goneElsewhere.map((s) => s.id));

  for (const set of missing) {
    const key = itemKey('set', set.id);
    if (gone.has(set.id)) {
      await removeLocal('set', set.id, { reason: 'deleted-elsewhere' });
      emitLocalChange({ kind: 'set', id: set.id, value: null });
    } else if (set.hiddenReason && set.replacedBySetId) {
      // Original that the old sharing code replaced with a copy and hid.
      await removeLocal('set', set.id, { reason: 'duplicate' });
    } else if (!metaByKey.get(key)?.foreign) {
      schedule(key, 0);
    }
  }

  await cleanUpSharedCopies(userId);
  await pruneRecovery();
  reportStatus({ lastSyncedAt: Date.now() });
  void moveEmbeddedImages(userId);
}

let movingImages = false;
/** Sets whose pictures could not be moved; tried again next visit. */
const imageMoveFailed = new Set<string>();

/** Older sets carry their pictures inside the card text, which makes a set
 *  megabytes large every time it is saved, downloaded or opened from a link.
 *  Moves them to image storage in the background, one set at a time. */
async function moveEmbeddedImages(userId: string): Promise<void> {
  if (movingImages || isOffline() || !isStorageImageUploadsEnabled()) return;
  if (!isLazyImageMigrationEnabled()) return;
  movingImages = true;
  try {
    const embedded = (await db.sets.toArray()).filter(
      (s) => s.userId === userId && !s.hiddenReason && hasEmbeddedImages(s),
    );
    for (const { id } of embedded) {
      if (currentUserId() !== userId || isOffline()) return;
      if (imageMoveFailed.has(id)) continue;
      const [set, meta] = [await db.sets.get(id), await getMeta('set', id)];
      // Sets with unsent changes move their pictures when they are uploaded.
      if (!set || meta.foreign || meta.base !== set.updatedAt) continue;
      try {
        // Upload the pictures first: the set only changes once all are stored.
        const prepared = await prepareSetForCloudSync(set);
        const moved = await db.transaction('rw', db.sets, async () => {
          const current = await db.sets.get(id);
          if (!current || current.updatedAt !== set.updatedAt) return false;
          // The smallest new version, so the library keeps its order.
          await db.sets.put({ ...current, cards: prepared.cards, updatedAt: set.updatedAt + 1 });
          return true;
        });
        if (moved) await syncNow('set', id);
      } catch (error) {
        imageMoveFailed.add(id);
        console.warn('Pictures of a set could not be moved yet:', error);
      }
    }
  } finally {
    movingImages = false;
  }
}

function hasEmbeddedImages(set: StudySet): boolean {
  return set.cards.some((c) =>
    [c.term, c.definition, c.imageData].some((text) => text?.includes('data:image/')),
  );
}

/** Change local-only bookkeeping without marking the set as edited. */
export async function patchSet(id: string, patch: Partial<StudySet>): Promise<StudySet | null> {
  const next = await db.transaction('rw', db.sets, async () => {
    const current = await db.sets.get(id);
    if (!current) return null;
    const patched = { ...current, ...patch };
    await db.sets.put(patched);
    return patched;
  });
  if (next) emitLocalChange({ kind: 'set', id, value: next });
  return next;
}

/** Remove what the old sharing code left behind. Runs after every pull and
 *  does nothing once the library is clean. */
async function cleanUpSharedCopies(userId: string): Promise<void> {
  const foreign = new Set((await db.syncMeta.toArray()).filter((m) => m.foreign).map((m) => m.key));
  const mine = (await db.sets.toArray()).filter(
    (s) => s.userId === userId && !s.hiddenReason && !foreign.has(itemKey('set', s.id)),
  );
  const plan = planCleanup(mine);

  for (const update of plan.updates) {
    const before = mine.find((s) => s.id === update.id);
    const saved = await changeSet(update.id, 'content', (current) => {
      // Edited since the plan was made: leave it for the next pull.
      if (!current || current.updatedAt !== before?.updatedAt) return null;
      return { ...update, updatedAt: Date.now() };
    });
    if (saved) emitLocalChange({ kind: 'set', id: saved.id, value: saved });
    schedule(itemKey('set', update.id), 0);
  }

  for (const { id, keptId } of plan.removals) {
    try {
      // The set that stays must be safely online before its duplicate goes.
      await syncNow('set', keptId);
      const kept = await db.sets.get(keptId);
      if (!kept || (await getMeta('set', keptId)).base !== kept.updatedAt) continue;
    } catch {
      continue; // tried again after the next pull
    }
    const now = await db.sets.get(id);
    if (!now || now.updatedAt !== mine.find((s) => s.id === id)?.updatedAt) continue;
    await removeLocal('set', id, { cloudOwner: userId, reason: 'duplicate' });
    await db.redirects.put({ oldId: id, newId: keptId });
    emitLocalChange({ kind: 'set', id, value: null });
    schedule(itemKey('set', id), 0);
  }
}

// ------------------------------------------------------------
// Folders (small rows: the newest edit wins)
// ------------------------------------------------------------

/** Another device may have moved `parentId` into `id` meanwhile. The database
 *  follows parents when it checks shared folders, so a loop must never reach it. */
async function wouldLoop(id: string, parentId: string, userId: string): Promise<boolean> {
  const cloud = new Map((await fetchCloudFolders(userId)).map((f) => [f.id, f.parentFolderId]));
  const seen = new Set<string>();
  for (let at: string | undefined = parentId; at && !seen.has(at); at = cloud.get(at)) {
    if (at === id) return true;
    seen.add(at);
  }
  return false;
}

async function pushFolder(id: string, userId: string, seen = new Set<string>()): Promise<string> {
  seen.add(id);
  for (let round = 0; round < MAX_CONFLICT_ROUNDS; round += 1) {
    const folder = await db.folders.get(id);
    if (!folder || (folder.userId && folder.userId !== userId)) return id;
    const meta = await getMeta('folder', id);
    if (meta.foreign || meta.base === folder.updatedAt) return id;

    // The parent row has to exist first (foreign key).
    const parentId = folder.parentFolderId;
    if (parentId && !seen.has(parentId)) {
      if ((await getMeta('folder', parentId)).base === null) {
        await pushFolder(parentId, userId, seen);
      }
    }
    const parentReady =
      parentId &&
      (await getMeta('folder', parentId)).base !== null &&
      !(await wouldLoop(id, parentId, userId));
    const row: Folder = { ...folder, userId, parentFolderId: parentReady ? parentId : undefined };

    const result = await writeCloudFolder(row, meta.base);
    if (result.status === 'ok') {
      const next = await db.transaction('rw', db.folders, db.syncMeta, async () => {
        const current = await db.folders.get(id);
        if (!current) return null;
        const unchanged = current.updatedAt === folder.updatedAt;
        const saved = unchanged ? { ...row, shareToken: current.shareToken } : { ...current, userId };
        await db.folders.put(saved);
        await db.syncMeta.put({
          key: meta.key,
          base: folder.updatedAt,
          contentDirty: !unchanged,
        });
        return { saved, unchanged };
      });
      if (!next) return id;
      emitLocalChange({ kind: 'folder', id, value: next.saved });
      if (next.unchanged) return id;
    } else if (result.status === 'conflict') {
      await applyCloudFolder(result.cloud);
    } else if (result.status === 'missing') {
      await db.syncMeta.put({ ...meta, base: null });
    } else {
      await db.syncMeta.put({ ...meta, foreign: true });
    }
  }
  throw new CloudSyncError('network', 'The folder kept changing while it was being saved.');
}

/** True when the local copy is newer and must go up. */
async function applyCloudFolder(cloud: Folder): Promise<boolean> {
  const result = await db.transaction(
    'rw',
    [db.folders, db.syncMeta, db.pendingDeletes],
    async () => {
      const key = itemKey('folder', cloud.id);
      if (await db.pendingDeletes.get(key)) return null;
      const local = await db.folders.get(cloud.id);
      const meta = await getMeta('folder', cloud.id);
      const edited = local && local.updatedAt !== meta.base;
      const keepLocal = Boolean(edited && local.updatedAt > cloud.updatedAt);
      const next: Folder = keepLocal
        ? { ...local!, userId: cloud.userId, shareToken: cloud.shareToken }
        : cloud;
      await db.folders.put(next);
      await db.syncMeta.put({ key, base: cloud.updatedAt, contentDirty: keepLocal });
      return { next, keepLocal };
    },
  );
  if (!result) return false;
  emitLocalChange({ kind: 'folder', id: cloud.id, value: result.next });
  return result.keepLocal;
}

export async function pullFolders(userId: string): Promise<void> {
  await assertSession(userId);
  await queuePendingDeletes('folder', userId);
  const confirmedBefore = new Set(
    (await db.syncMeta.toArray()).filter((m) => m.base !== null).map((m) => m.key),
  );
  const cloudFolders = await fetchCloudFolders(userId);
  await assertSession(userId);
  const inCloud = new Set(cloudFolders.map((f) => f.id));

  for (const cloud of cloudFolders) {
    const key = itemKey('folder', cloud.id);
    if (await applyCloudFolder(cloud)) schedule(key, 0);
  }

  let verified = false;
  for (const folder of await db.folders.toArray()) {
    if (inCloud.has(folder.id) || (folder.userId && folder.userId !== userId)) continue;
    const meta = await getMeta('folder', folder.id);
    if (meta.foreign) continue;
    if (confirmedBefore.has(meta.key) && !meta.contentDirty) {
      if (!verified) {
        await assertSession(userId, true);
        verified = true;
      }
      await removeLocal('folder', folder.id);
      emitLocalChange({ kind: 'folder', id: folder.id, value: null });
    } else {
      schedule(meta.key, 0);
    }
  }
  reportStatus({ lastSyncedAt: Date.now() });
}

// ------------------------------------------------------------
// Deletes, and closing the tab
// ------------------------------------------------------------

const LEGACY_PENDING_DELETES: Record<SyncKind, string> = {
  set: 'sf_pending_set_deletes',
  folder: 'sf_pending_folder_deletes',
};

/** Deletes that older versions of the app recorded in localStorage. */
async function adoptLegacyPendingDeletes(kind: SyncKind, userId: string): Promise<void> {
  try {
    const raw = localStorage.getItem(LEGACY_PENDING_DELETES[kind]);
    if (!raw) return;
    for (const id of JSON.parse(raw) as string[]) {
      const stillHere = kind === 'set' ? await db.sets.get(id) : await db.folders.get(id);
      if (!stillHere) await db.pendingDeletes.put({ key: itemKey(kind, id), kind, id, userId });
    }
    localStorage.removeItem(LEGACY_PENDING_DELETES[kind]);
  } catch {
    // unreadable list: nothing to carry over
  }
}

/** Schedule the deletes this user still has outstanding. */
async function queuePendingDeletes(kind: SyncKind, userId: string): Promise<void> {
  await adoptLegacyPendingDeletes(kind, userId);
  for (const item of await db.pendingDeletes.where('userId').equals(userId).toArray()) {
    if (item.kind === kind) schedule(item.key, 0);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', flushSyncQueue);
  window.addEventListener('offline', () => reportStatus());
  // Send waiting changes before the tab may be frozen or closed. Whatever
  // doesn't make it is found again by the next pull.
  const flushPending = () => {
    if (timers.size > 0) flushSyncQueue();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPending();
  });
  window.addEventListener('pagehide', flushPending);
}
