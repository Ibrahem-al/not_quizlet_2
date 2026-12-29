import type { Folder, StudySet } from '@/types';
import { db } from '@/db';
import { clearShareToken, CloudSyncError, ensureShareToken } from '@/lib/cloudSync';
import { emitLocalChange } from '@/lib/localChanges';
import { patchSet, syncNow } from '@/lib/syncEngine';

// ============================================================
// Share links. The item is saved online first and shared as it is: sharing
// never creates another copy of it.
// ============================================================

/** Share a set. `id` differs from the one passed in only when the set had to
 *  be moved into this account (see claimForeignSet). */
export async function shareSet(setId: string): Promise<{ id: string; token: string }> {
  const id = await syncNow('set', setId, true);
  if (!(await db.sets.get(id))) {
    throw new CloudSyncError('not_synced', 'This set was deleted on another device.');
  }
  const token = await ensureShareToken('set', id);
  await patchSet(id, { shareToken: token });
  return { id, token };
}

export async function unshareSet(setId: string): Promise<void> {
  await clearShareToken('set', setId);
  await patchSet(setId, { shareToken: undefined });
}

async function patchFolderToken(id: string, shareToken: string | undefined): Promise<void> {
  const next = await db.transaction('rw', db.folders, async () => {
    const current = await db.folders.get(id);
    if (!current) return null;
    const patched: Folder = { ...current, shareToken };
    await db.folders.put(patched);
    return patched;
  });
  if (next) emitLocalChange({ kind: 'folder', id, value: next });
}

const PARALLEL_UPLOADS = 4;

/** Share a folder with everything in it. Sets that could not be uploaded are
 *  returned by title so the user is told what visitors will not see. */
export async function shareFolder(
  folderId: string,
  descendantIds: string[],
  sets: StudySet[],
): Promise<{ token: string; failed: string[] }> {
  // One at a time: a parent has to exist before its children.
  for (const id of [folderId, ...descendantIds]) await syncNow('folder', id);

  const inside = new Set([folderId, ...descendantIds]);
  const queue = sets.filter((s) => s.folderId && inside.has(s.folderId));
  const failed: string[] = [];
  const worker = async () => {
    for (let set = queue.shift(); set; set = queue.shift()) {
      try {
        await syncNow('set', set.id, true);
      } catch (error) {
        console.warn('Could not upload a set for folder sharing:', set.id, error);
        failed.push(set.title);
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_UPLOADS }, worker));

  const token = await ensureShareToken('folder', folderId);
  await patchFolderToken(folderId, token);
  return { token, failed };
}

export async function unshareFolder(folderId: string): Promise<void> {
  await clearShareToken('folder', folderId);
  await patchFolderToken(folderId, undefined);
}

/** Copy text, reporting whether it really reached the clipboard: browsers
 *  refuse when the click that asked for it was too long ago. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
