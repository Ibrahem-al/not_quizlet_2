import type { Folder, FolderColor, StudySet } from '@/types';
import {
  foldersBelow,
  foldersIn,
  freeName,
  nameKey,
  namesIn,
  placeOfSet,
  folderPlaces,
  type ItemKind,
  type Place,
} from '@/lib/folderTree';
import { generateId } from '@/lib/utils';
import { useFolderStore } from '@/stores/useFolderStore';
import { useNameNoticeStore, type NameNotice } from '@/stores/useNameNoticeStore';
import { useSetStore } from '@/stores/useSetStore';

// ============================================================
// Everything that creates, names, moves or removes sets and folders. Going
// through here keeps names unique in every place; when a number had to be
// added, the user is told and can change the name (NameNoticeDialog).
// ============================================================

const setStore = () => useSetStore.getState();
const folderStore = () => useFolderStore.getState();

/** Names can only be compared once this device's library is loaded. */
async function ready(): Promise<void> {
  await Promise.all([setStore().hydrate(), folderStore().hydrate()]);
}

const takenNames = (kind: ItemKind, place: Place, exceptId?: string) =>
  namesIn(kind, place, setStore().sets, folderStore().folders, exceptId);

/** A place that no longer exists means the top level. */
const existing = (place: Place): Place =>
  folderStore().folders.some((f) => f.id === place) ? place : undefined;

function placeOf(kind: ItemKind, id: string): Place {
  const { folders } = folderStore();
  if (kind === 'folder') return folderPlaces(folders).get(id);
  const set = setStore().sets.find((s) => s.id === id);
  return set && placeOfSet(set, folders);
}

const tell = (notices: NameNotice[]) =>
  useNameNoticeStore.getState().add(notices.filter((n) => n.name !== n.wanted.trim()));

// --- Creating ---

export async function createSet(
  title: string,
  place: Place,
  extra: Partial<StudySet> = {},
): Promise<string> {
  await ready();
  const folderId = existing(place);
  const name = freeName(title, takenNames('set', folderId));
  const id = generateId();
  const now = Date.now();
  await setStore().addSet({
    description: '',
    tags: [],
    cards: [],
    lastStudied: 0,
    studyStats: { totalSessions: 0, averageAccuracy: 0, streakDays: 0 },
    visibility: 'private',
    createdAt: now,
    ...extra,
    id,
    title: name,
    folderId,
    updatedAt: now,
  });
  tell([{ kind: 'set', id, wanted: title, name }]);
  return id;
}

export async function createFolder(
  wanted: string,
  color: FolderColor,
  place: Place,
): Promise<string> {
  await ready();
  const parentFolderId = existing(place);
  const name = freeName(wanted, takenNames('folder', parentFolderId));
  const id = generateId();
  const now = Date.now();
  await folderStore().addFolder({
    id,
    userId: '',
    name,
    description: '',
    color,
    parentFolderId,
    createdAt: now,
    updatedAt: now,
  });
  tell([{ kind: 'folder', id, wanted, name }]);
  return id;
}

// --- Naming ---

/** Whether another item in the same place already has this name. */
export function isNameTaken(kind: ItemKind, id: string, name: string): boolean {
  return takenNames(kind, placeOf(kind, id), id).some((n) => nameKey(n) === nameKey(name));
}

/** The name an item gets if it is renamed to `wanted` where it is now. */
export const nameFor = (kind: ItemKind, id: string, wanted: string): string =>
  freeName(wanted, takenNames(kind, placeOf(kind, id), id));

export async function renameItem(kind: ItemKind, id: string, wanted: string): Promise<void> {
  const name = nameFor(kind, id, wanted);
  if (kind === 'set') await setStore().patchDetails(id, { title: name });
  else await folderStore().patchFolder(id, { name });
  tell([{ kind, id, wanted, name }]);
}

/** Give all but the first of these the next free number. */
export async function numberSameNames(kind: ItemKind, ids: string[]): Promise<void> {
  for (const id of ids.slice(1)) {
    const wanted =
      kind === 'set'
        ? setStore().sets.find((s) => s.id === id)?.title
        : folderStore().folders.find((f) => f.id === id)?.name;
    if (wanted !== undefined) await renameItem(kind, id, wanted);
  }
}

// --- Moving ---

/** Folders cannot go into themselves or into a folder inside them. */
export function canMoveTo(kind: ItemKind, id: string, place: Place): boolean {
  if (kind === 'set' || place === undefined) return true;
  return place !== id && !foldersBelow(id, folderStore().folders).includes(place);
}

async function relocate(kind: ItemKind, id: string, place: Place): Promise<NameNotice[]> {
  const item =
    kind === 'set'
      ? setStore().sets.find((s) => s.id === id)
      : folderStore().folders.find((f) => f.id === id);
  if (!item) return [];
  const wanted = 'title' in item ? item.title : item.name;
  const name = freeName(wanted, takenNames(kind, place, id));
  if (kind === 'set') {
    await setStore().patchDetails(id, { folderId: place, title: name });
  } else {
    await folderStore().patchFolder(id, { parentFolderId: place, name });
  }
  return [{ kind, id, wanted, name }];
}

export async function moveItem(kind: ItemKind, id: string, place: Place): Promise<void> {
  await ready();
  const target = existing(place);
  if (!canMoveTo(kind, id, target) || placeOf(kind, id) === target) return;
  tell(await relocate(kind, id, target));
}

// --- Removing ---

/** Delete a folder. Its contents either move up to where the folder was, or
 *  are deleted with it. */
export async function deleteFolder(id: string, withContents: boolean): Promise<void> {
  await ready();
  const { folders } = folderStore();
  const { sets } = setStore();
  if (withContents) {
    const all = [id, ...foldersBelow(id, folders)];
    for (const set of sets.filter((s) => s.folderId && all.includes(s.folderId))) {
      await setStore().removeSet(set.id);
    }
    // Deepest first, so what is left is a complete tree if this is cut short.
    for (const folderId of all.reverse()) await folderStore().removeFolder(folderId);
    return;
  }
  const parent = placeOf('folder', id);
  const notices: NameNotice[] = [];
  for (const set of sets.filter((s) => s.folderId === id)) {
    notices.push(...(await relocate('set', set.id, parent)));
  }
  // The folder itself is about to go, so its own name is free again.
  const inside: Folder[] = foldersIn(id, folders);
  await folderStore().removeFolder(id);
  for (const child of inside) notices.push(...(await relocate('folder', child.id, parent)));
  tell(notices);
}
