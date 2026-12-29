import type { Folder, StudySet } from '@/types';

// ============================================================
// The library works like a file system: every set and folder is in exactly one
// place (a folder, or the top level), and no two sets or two folders in one
// place share a name.
// ============================================================

/** A folder id, or undefined for the top level. */
export type Place = string | undefined;
export type ItemKind = 'set' | 'folder';

/** Folder ids that lead back to themselves through their parents. Two devices
 *  moving folders into each other at the same time can cause this. */
function foldersInLoop(byId: Map<string, Folder>, start: string): string[] {
  const path: string[] = [];
  let current: string | undefined = start;
  while (current && byId.has(current)) {
    const at = path.indexOf(current);
    if (at >= 0) return path.slice(at);
    path.push(current);
    current = byId.get(current)!.parentFolderId;
  }
  return [];
}

/** Where each folder really is. A folder whose parent is gone counts as top
 *  level, and one folder of a loop does too, so nothing can become
 *  unreachable. Every device picks the same one. */
export function folderPlaces(folders: Folder[]): Map<string, Place> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const places = new Map<string, Place>();
  for (const folder of folders) {
    const parent = folder.parentFolderId;
    const loop = parent ? foldersInLoop(byId, folder.id) : [];
    const cutHere = loop.includes(folder.id) && [...loop].sort()[0] === folder.id;
    places.set(folder.id, parent && byId.has(parent) && !cutHere ? parent : undefined);
  }
  return places;
}

export function placeOfSet(set: StudySet, folders: Folder[]): Place {
  return folders.some((f) => f.id === set.folderId) ? set.folderId : undefined;
}

export function foldersIn(place: Place, folders: Folder[]): Folder[] {
  const places = folderPlaces(folders);
  return folders
    .filter((f) => places.get(f.id) === place)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** Everything below a folder, nearest first, without the folder itself. */
export function foldersBelow(id: string, folders: Folder[]): string[] {
  const places = folderPlaces(folders);
  const below: string[] = [];
  let level = [id];
  while (level.length > 0) {
    level = folders.filter((f) => level.includes(places.get(f.id) ?? '')).map((f) => f.id);
    below.push(...level);
  }
  return below;
}

/** The folder and the ones around it, outermost first. */
export function folderPath(id: Place, folders: Folder[]): Folder[] {
  const places = folderPlaces(folders);
  const path: Folder[] = [];
  let current = id;
  while (current) {
    const folder = folders.find((f) => f.id === current);
    if (!folder) break;
    path.unshift(folder);
    current = places.get(current);
  }
  return path;
}

export const pathLabel = (id: Place, folders: Folder[]): string =>
  folderPath(id, folders)
    .map((f) => f.name)
    .join(' / ');

/** Every folder in reading order with its depth, for lists and menus. */
export function flattenFolders(folders: Folder[]): { folder: Folder; depth: number }[] {
  const walk = (place: Place, depth: number): { folder: Folder; depth: number }[] =>
    foldersIn(place, folders).flatMap((folder) => [
      { folder, depth },
      ...walk(folder.id, depth + 1),
    ]);
  return walk(undefined, 0);
}

// --- Names ---

/** Two names with the same key count as the same name. */
export const nameKey = (name: string): string =>
  name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

const NUMBER_AT_END = /\s*\(\d{1,2}\)$/;

/** `wanted`, or "wanted (2)", "wanted (3)"... when it is already taken. */
export function freeName(wanted: string, taken: string[]): string {
  const name = wanted.trim();
  const used = new Set(taken.map(nameKey));
  if (!used.has(nameKey(name))) return name;
  const stem = name.replace(NUMBER_AT_END, '') || name;
  let n = 2;
  while (used.has(nameKey(`${stem} (${n})`))) n += 1;
  return `${stem} (${n})`;
}

/** Names already used in one place by other items of this kind. */
export function namesIn(
  kind: ItemKind,
  place: Place,
  sets: StudySet[],
  folders: Folder[],
  exceptId?: string,
): string[] {
  if (kind === 'folder') {
    return foldersIn(place, folders).filter((f) => f.id !== exceptId).map((f) => f.name);
  }
  return sets
    .filter((s) => s.id !== exceptId && placeOfSet(s, folders) === place)
    .map((s) => s.title);
}

export interface SameNameGroup {
  kind: ItemKind;
  /** Oldest first: that one keeps the plain name. */
  ids: string[];
}

/** Items that already share a name with a neighbour, for example because two
 *  devices were offline at the same time. */
export function findSameNames(sets: StudySet[], folders: Folder[]): SameNameGroup[] {
  const places = folderPlaces(folders);
  const known = new Set(folders.map((f) => f.id));
  const groups = new Map<string, { kind: ItemKind; items: { id: string; createdAt: number }[] }>();
  const add = (kind: ItemKind, place: Place, name: string, item: { id: string; createdAt: number }) => {
    const key = [kind, place ?? '', nameKey(name)].join('\u0001');
    const group = groups.get(key) ?? { kind, items: [] };
    group.items.push(item);
    groups.set(key, group);
  };
  for (const s of sets) add('set', s.folderId && known.has(s.folderId) ? s.folderId : undefined, s.title, s);
  for (const f of folders) add('folder', places.get(f.id), f.name, f);
  return [...groups.values()]
    .filter((g) => g.items.length > 1)
    .map(({ kind, items }) => ({
      kind,
      ids: items
        .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
        .map((i) => i.id),
    }));
}
