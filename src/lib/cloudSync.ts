import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import type { StudySet, Folder } from '@/types';
import { isLazyImageMigrationEnabled } from '@/lib/featureFlags';
import {
  migrateInlineHtmlImagesToStorage,
  uploadBase64ImageToStorage,
  type CardImageStorageContext,
} from '@/lib/storageImages';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { compressBase64InHtml, compressImage } from '@/lib/utils';

// ============================================================
// Column mapping: App uses camelCase, Supabase uses snake_case
// ============================================================

interface DbRow {
  id: string;
  user_id: string;
  title: string;
  description: string;
  tags: string[];
  cards: unknown[];
  created_at: number;
  updated_at: number;
  last_studied: number;
  study_stats: { totalSessions: number; averageAccuracy: number; streakDays: number };
  visibility: 'private' | 'public';
  folder_id: string | null;
  share_token: string | null;
}

const BASE64_CHAR_MULTIPLIER = 1.37;
const MAX_EMBEDDED_MEDIA_BYTES = 500 * 1024;
const MAX_EMBEDDED_MEDIA_CHARS = Math.floor(MAX_EMBEDDED_MEDIA_BYTES * BASE64_CHAR_MULTIPLIER);
const MAX_SHARE_PAYLOAD_BYTES = 4 * 1024 * 1024;

export type CloudSyncErrorCode =
  | 'payload_too_large'
  | 'auth'
  | 'permission'
  | 'validation'
  | 'network'
  | 'not_synced'
  | 'unknown';

export class CloudSyncError extends Error {
  code: CloudSyncErrorCode;
  causeMessage?: string;
  details?: string;

  constructor(
    code: CloudSyncErrorCode,
    message: string,
    options?: { causeMessage?: string; details?: string },
  ) {
    super(message);
    this.name = 'CloudSyncError';
    this.code = code;
    this.causeMessage = options?.causeMessage;
    this.details = options?.details;
  }
}

function estimateSerializedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

function isImageDataUri(value: string): boolean {
  return /^data:image\/[^;]+;base64,/i.test(value);
}

function getCardImageStorageContext(
  set: StudySet,
  cardId: string,
): CardImageStorageContext | null {
  if (!set.userId) return null;
  return {
    userId: set.userId,
    setId: set.id,
    cardId,
  };
}

async function compressImageDataUri(dataUri: string): Promise<string> {
  try {
    const response = await fetch(dataUri);
    const blob = await response.blob();
    return await compressImage(blob);
  } catch {
    return dataUri;
  }
}

function classifyStorageError(error: unknown, operation: string): CloudSyncError {
  const details = error instanceof Error ? error.message : String(error);

  if (/row-level security|permission denied|violates row-level security policy|not allowed/i.test(details)) {
    return new CloudSyncError('permission', `Failed to ${operation}.`, { details });
  }
  if (/bucket|storage/i.test(details)) {
    return new CloudSyncError('validation', `Failed to ${operation}.`, { details });
  }
  if (/network|fetch|timeout|connection|load failed/i.test(details)) {
    return new CloudSyncError('network', `Failed to ${operation}.`, { details });
  }

  return new CloudSyncError('unknown', `Failed to ${operation}.`, { details });
}

function validateSetForCloudSync(set: StudySet): void {
  if (!Array.isArray(set.tags)) {
    throw new CloudSyncError('validation', 'This set has invalid tags data.');
  }
  if (!Array.isArray(set.cards)) {
    throw new CloudSyncError('validation', 'This set has invalid card data.');
  }
  if (set.visibility !== 'private' && set.visibility !== 'public') {
    throw new CloudSyncError('validation', 'This set has an invalid visibility value.');
  }
}

/** Validate a set and move or compress its media before uploading. */
export async function prepareSetForCloudSync(set: StudySet): Promise<StudySet> {
  validateSetForCloudSync(set);

  let changed = false;
  const preparedCards = await Promise.all(
    set.cards.map(async (card) => {
      let nextCard = card;
      const imageContext = getCardImageStorageContext(set, card.id);
      const shouldMigrateImages = isLazyImageMigrationEnabled() && imageContext !== null;

      let term = await compressBase64InHtml(card.term);
      if (shouldMigrateImages) {
        try {
          term = await migrateInlineHtmlImagesToStorage(term, imageContext);
        } catch (error) {
          throw classifyStorageError(error, 'move inline card images to cloud storage');
        }
      }
      if (term !== nextCard.term) {
        nextCard = { ...nextCard, term };
      }

      let definition = await compressBase64InHtml(card.definition);
      if (shouldMigrateImages) {
        try {
          definition = await migrateInlineHtmlImagesToStorage(definition, imageContext);
        } catch (error) {
          throw classifyStorageError(error, 'move inline card images to cloud storage');
        }
      }
      if (definition !== nextCard.definition) {
        nextCard = { ...nextCard, definition };
      }

      if (nextCard.imageData && isImageDataUri(nextCard.imageData)) {
        if (shouldMigrateImages) {
          try {
            const imageUrl = await uploadBase64ImageToStorage(nextCard.imageData, imageContext);
            if (imageUrl !== nextCard.imageData) {
              nextCard = { ...nextCard, imageData: imageUrl };
            }
          } catch (error) {
            throw classifyStorageError(error, 'move card attachments to cloud storage');
          }
        } else if (nextCard.imageData.length > MAX_EMBEDDED_MEDIA_CHARS) {
          const compressedImage = await compressImageDataUri(nextCard.imageData);
          if (compressedImage.length < nextCard.imageData.length) {
            nextCard = { ...nextCard, imageData: compressedImage };
          }
        }
      }

      if ((nextCard.imageData?.length ?? 0) > MAX_EMBEDDED_MEDIA_CHARS) {
        throw new CloudSyncError(
          'payload_too_large',
          'This set includes an image attachment that is too large to sync.',
          { details: 'Reduce the image size or remove the attachment and try again.' },
        );
      }

      if ((nextCard.audioData?.length ?? 0) > MAX_EMBEDDED_MEDIA_CHARS) {
        throw new CloudSyncError(
          'payload_too_large',
          'This set includes an audio attachment that is too large to sync.',
          { details: 'Remove the large audio attachment and try again.' },
        );
      }

      if (nextCard !== card) {
        changed = true;
      }

      return nextCard;
    }),
  );

  const preparedSet = changed ? { ...set, cards: preparedCards } : set;
  const payloadBytes = estimateSerializedBytes(setToRow(preparedSet));
  if (payloadBytes > MAX_SHARE_PAYLOAD_BYTES) {
    throw new CloudSyncError(
      'payload_too_large',
      'This set is too large to sync for sharing.',
      {
        details: `Share payload is ${(payloadBytes / (1024 * 1024)).toFixed(1)} MB after compression.`,
      },
    );
  }

  return preparedSet;
}

function classifySupabaseError(error: PostgrestError, operation: string): CloudSyncError {
  const details = [error.message, error.details, error.hint].filter(Boolean).join(' ');
  const as = (code: CloudSyncErrorCode) =>
    new CloudSyncError(code, `Failed to ${operation}.`, { causeMessage: error.message, details });

  // Prefer the Postgres/PostgREST code: messages can mention column names such
  // as "share_token" that look like an auth problem.
  const code = error.code ?? '';
  if (code === '42501') return as('permission');
  if (/^PGRST30/.test(code)) return as('auth');
  if (/^(22|23)/.test(code)) return as('validation');

  if (/payload too large|request entity too large|body exceeded|too large/i.test(details)) {
    return as('payload_too_large');
  }
  if (/row-level security|permission denied|not allowed/i.test(details)) return as('permission');
  if (/\bjwt\b|session (expired|missing|not found)|not authenticated/i.test(details)) return as('auth');
  if (/network|fetch|timeout|connection|load failed/i.test(details)) return as('network');
  if (/check constraint|violates|invalid input|malformed|not-null/i.test(details)) {
    return as('validation');
  }
  return as('unknown');
}

/** One line for the sync indicator and the editor. */
export function getSyncErrorMessage(error: unknown, title?: string): string {
  const name = title ? `"${title}"` : 'A change';
  switch (error instanceof CloudSyncError ? error.code : 'unknown') {
    case 'payload_too_large':
      return `${name} is too large to save online. Remove large images or audio.`;
    case 'auth':
      return 'Your session expired. Sign in again to save online.';
    case 'permission':
      return `${name} could not be saved online with this account.`;
    case 'validation':
      return `${name} contains something that could not be saved online.`;
    case 'network':
      return 'No connection to the server. Retrying automatically.';
    default:
      return `${name} could not be saved online yet. Retrying automatically.`;
  }
}

export function getShareLinkErrorMessage(error: unknown): string {
  if (error instanceof CloudSyncError) {
    switch (error.code) {
      case 'payload_too_large':
        return 'This set is too large to share. Compress or remove large images/audio and try again.';
      case 'auth':
        return 'Your session expired. Sign in again, then try sharing this set.';
      case 'permission':
        return 'You do not have permission to share this set.';
      case 'validation':
        return 'This set contains data that could not be synced. Review its media and try again.';
      case 'not_synced':
        return 'Failed to create share link. The set could not be synced to the cloud.';
      case 'network':
        return 'Failed to create share link. Check your connection and try again.';
      default:
        return 'Failed to create share link. Please try again.';
    }
  }

  return 'Failed to create share link. Please try again.';
}

export function getFolderShareLinkErrorMessage(error: unknown): string {
  if (error instanceof CloudSyncError) {
    switch (error.code) {
      case 'payload_too_large':
        return 'A set in this folder is too large to share. Compress or remove large images/audio and try again.';
      case 'auth':
        return 'Your session expired. Sign in again, then try sharing this folder.';
      case 'permission':
        return 'You do not have permission to share this folder.';
      case 'validation':
        return 'Some folder content could not be synced. Review the sets inside and try again.';
      case 'not_synced':
        return 'Failed to create the folder share link because the folder tree did not fully sync to the cloud.';
      case 'network':
        return 'Failed to create the folder share link. Check your connection and try again.';
      default:
        return 'Failed to create the folder share link. Please try again.';
    }
  }

  return 'Failed to create the folder share link. Please try again.';
}

function rowToSet(row: DbRow): StudySet {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    description: row.description,
    tags: row.tags ?? [],
    cards: (row.cards ?? []) as StudySet['cards'],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastStudied: row.last_studied,
    studyStats: row.study_stats ?? { totalSessions: 0, averageAccuracy: 0, streakDays: 0 },
    visibility: row.visibility,
    folderId: row.folder_id ?? undefined,
    shareToken: row.share_token ?? undefined,
  };
}

function setToRow(set: StudySet): Record<string, unknown> {
  return {
    id: set.id,
    user_id: set.userId,
    title: set.title,
    description: set.description,
    tags: set.tags,
    cards: set.cards,
    created_at: set.createdAt,
    updated_at: set.updatedAt,
    last_studied: set.lastStudied,
    study_stats: set.studyStats,
    visibility: set.visibility,
    folder_id: set.folderId ?? null,
    share_token: set.shareToken ?? null,
  };
}

// ============================================================
// Rows: versioned reads and writes
//
// `updated_at` doubles as the row version. A write only lands when the row is
// still at the version this device last saw, so an old tab or an offline
// device can never overwrite newer work without noticing. share_token is
// never part of a content write: only the share functions below touch it.
// ============================================================

type Table = 'study_sets' | 'folders';

const PAGE_SIZE = 500;
const FULL_ROW_FETCH_CHUNK = 25;

function requireClient(): SupabaseClient {
  if (!isSupabaseConfigured() || !supabase) {
    throw new CloudSyncError('unknown', 'Cloud sync is not configured.');
  }
  return supabase;
}

/** Without a live session PostgREST answers as an anonymous visitor: reads
 *  come back empty and deletes match nothing, both without an error. Every
 *  sync operation checks first so that is never mistaken for real data. */
export async function assertSession(userId: string, verifyWithServer = false): Promise<void> {
  const client = requireClient();
  const { data } = await client.auth.getSession();
  if (data.session?.user.id !== userId) {
    throw new CloudSyncError('auth', 'Not signed in to the account that owns this data.');
  }
  if (!verifyWithServer) return;
  const { data: verified, error } = await client.auth.getUser();
  if (error || verified.user?.id !== userId) {
    throw new CloudSyncError('auth', 'The session could not be verified.');
  }
}

export interface ManifestRow {
  id: string;
  updated_at: number;
  share_token: string | null;
}

async function fetchAllPages<T>(table: Table, columns: string, userId: string): Promise<T[]> {
  const client = requireClient();
  const rows: T[] = [];
  // Supabase caps one response at 1000 rows, so a large library needs pages.
  for (;;) {
    const { data, error } = await client
      .from(table)
      .select(columns)
      .eq('user_id', userId)
      .order('id')
      .range(rows.length, rows.length + PAGE_SIZE - 1);
    if (error) throw classifySupabaseError(error, 'load your library');
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}

/** Version of every set the user has in the cloud, without the cards. */
export function fetchSetManifest(userId: string): Promise<ManifestRow[]> {
  return fetchAllPages<ManifestRow>('study_sets', 'id, updated_at, share_token', userId);
}

export async function fetchCloudFolders(userId: string): Promise<Folder[]> {
  return (await fetchAllPages<FolderDbRow>('folders', '*', userId)).map(rowToFolder);
}

/** Full sets, cards included, for just these ids. */
export async function fetchCloudSets(ids: string[]): Promise<StudySet[]> {
  const client = requireClient();
  const sets: StudySet[] = [];
  for (let i = 0; i < ids.length; i += FULL_ROW_FETCH_CHUNK) {
    const { data, error } = await client
      .from('study_sets')
      .select('*')
      .in('id', ids.slice(i, i + FULL_ROW_FETCH_CHUNK));
    if (error) throw classifySupabaseError(error, 'load your sets');
    sets.push(...((data ?? []) as DbRow[]).map(rowToSet));
  }
  return sets;
}

export type WriteResult<T> =
  | { status: 'ok' }
  /** The cloud has a version this device has not seen. It may be this very
   *  write, if an earlier attempt landed but its answer was lost. */
  | { status: 'conflict'; cloud: T }
  /** The row was deleted since this device last saw it. */
  | { status: 'missing' }
  /** The id is taken by a row in another account. */
  | { status: 'foreign' };

async function writeRow(
  table: Table,
  row: Record<string, unknown>,
  base: number | null,
  operation: string,
): Promise<WriteResult<unknown>> {
  const client = requireClient();
  const id = row.id as string;

  const readCurrent = async () => {
    const { data, error } = await client.from(table).select('*').eq('id', id).maybeSingle();
    if (error) throw classifySupabaseError(error, operation);
    return data as { updated_at: number; user_id: string } | null;
  };
  if (base !== null) {
    const { data, error } = await client
      .from(table)
      .update(row)
      .eq('id', id)
      .eq('updated_at', base)
      .select('id');
    if (error) throw classifySupabaseError(error, operation);
    if ((data?.length ?? 0) > 0) return { status: 'ok' };
    const current = await readCurrent();
    return current ? { status: 'conflict', cloud: current } : { status: 'missing' };
  }

  const { error } = await client.from(table).insert(row);
  if (!error) return { status: 'ok' };
  if (error.code !== '23505') throw classifySupabaseError(error, operation);
  const current = await readCurrent();
  return current ? { status: 'conflict', cloud: current } : { status: 'foreign' };
}

export async function writeCloudSet(
  set: StudySet,
  base: number | null,
): Promise<WriteResult<StudySet>> {
  const row = setToRow(set);
  delete row.share_token;
  const result = await writeRow('study_sets', row, base, 'save this set online');
  return result.status === 'conflict'
    ? { status: 'conflict', cloud: rowToSet(result.cloud as DbRow) }
    : result;
}

export async function writeCloudFolder(
  folder: Folder,
  base: number | null,
): Promise<WriteResult<Folder>> {
  const row = folderToRow(folder);
  delete row.share_token;
  const result = await writeRow('folders', row, base, 'save this folder online');
  return result.status === 'conflict'
    ? { status: 'conflict', cloud: rowToFolder(result.cloud as FolderDbRow) }
    : result;
}

/** Deleting a row that is already gone counts as success. */
export async function deleteCloudRow(kind: 'set' | 'folder', id: string): Promise<void> {
  const { error } = await requireClient()
    .from(kind === 'set' ? 'study_sets' : 'folders')
    .delete()
    .eq('id', id);
  if (error) throw classifySupabaseError(error, 'delete this online');
}

// ============================================================
// Share links
// ============================================================

/** Return the item's share token, creating one only if it has none, so
 *  sharing again never breaks a link that was already handed out. */
export async function ensureShareToken(kind: 'set' | 'folder', id: string): Promise<string> {
  const client = requireClient();
  const table: Table = kind === 'set' ? 'study_sets' : 'folders';

  const created = await client
    .from(table)
    .update({ share_token: crypto.randomUUID() })
    .eq('id', id)
    .is('share_token', null)
    .select('share_token');
  if (created.error) throw classifySupabaseError(created.error, 'create a share link');
  const token = (created.data as { share_token: string }[] | null)?.[0]?.share_token;
  if (token) return token;

  const existing = await client.from(table).select('share_token').eq('id', id).maybeSingle();
  if (existing.error) throw classifySupabaseError(existing.error, 'create a share link');
  const current = (existing.data as { share_token: string | null } | null)?.share_token;
  if (current) return current;
  throw new CloudSyncError('not_synced', 'The item is not in the cloud yet.');
}

export async function clearShareToken(kind: 'set' | 'folder', id: string): Promise<void> {
  const { error } = await requireClient()
    .from(kind === 'set' ? 'study_sets' : 'folders')
    .update({ share_token: null })
    .eq('id', id);
  if (error) throw classifySupabaseError(error, 'remove this share link');
}

// ============================================================
// Shared content cache: moving between a shared page and its study modes
// doesn't download it again. In memory only, so reloading the page always
// shows the owner's latest version.
// ============================================================

const CACHE_TTL_MS = 5 * 60 * 1000;
const sharedCache = new Map<string, { data: unknown; expiry: number }>();

function getCachedData<T>(key: string): T | null {
  const hit = sharedCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiry) {
    sharedCache.delete(key);
    return null;
  }
  return hit.data as T;
}

function setCachedData(key: string, data: unknown): void {
  sharedCache.set(key, { data, expiry: Date.now() + CACHE_TTL_MS });
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Fetch a shared set by token; works without signing in. Null means the link
 *  does not exist. Throws when the server could not be reached. */
export async function fetchSharedSet(shareToken: string): Promise<StudySet | null> {
  if (!UUID.test(shareToken)) return null;
  const client = requireClient();

  const cacheKey = `set:${shareToken}`;
  const cached = getCachedData<StudySet>(cacheKey);
  if (cached) return cached;

  // The token-filtered RPC is the only read path for shared sets: migration
  // 005 dropped the table policies that allowed direct reads.
  const { data, error } = await client.rpc('get_shared_set', { p_share_token: shareToken });
  if (error) throw classifySupabaseError(error, 'load this shared set');
  const row = (data as DbRow[] | null)?.[0];
  if (!row) return null;

  const result = rowToSet(row);
  setCachedData(cacheKey, result);
  return result;
}

// ============================================================
// Folder column mapping
// ============================================================

interface FolderDbRow {
  id: string;
  user_id: string;
  name: string;
  description: string;
  parent_folder_id: string | null;
  color: string;
  created_at: number;
  updated_at: number;
  share_token: string | null;
}

function rowToFolder(row: FolderDbRow): Folder {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    description: row.description,
    parentFolderId: row.parent_folder_id ?? undefined,
    color: (row.color ?? 'blue') as Folder['color'],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    shareToken: row.share_token ?? undefined,
  };
}

function folderToRow(folder: Folder): Record<string, unknown> {
  return {
    id: folder.id,
    user_id: folder.userId,
    name: folder.name,
    description: folder.description,
    parent_folder_id: folder.parentFolderId ?? null,
    color: folder.color,
    created_at: folder.createdAt,
    updated_at: folder.updatedAt,
    share_token: folder.shareToken ?? null,
  };
}

export interface SharedFolder {
  folder: Folder;
  subfolders: Folder[];
  sets: StudySet[];
}

/** Fetch a shared folder with everything inside it; works without signing in.
 *  Null means the link does not exist. Throws when it could not be loaded. */
export async function fetchSharedFolder(
  shareToken: string,
  options?: { bypassCache?: boolean },
): Promise<SharedFolder | null> {
  if (!UUID.test(shareToken)) return null;
  const client = requireClient();

  const cacheKey = `folder:${shareToken}`;
  if (!options?.bypassCache) {
    const cached = getCachedData<SharedFolder>(cacheKey);
    if (cached) return cached;
  }

  const [foldersRes, setsRes] = await Promise.all([
    client.rpc('get_shared_folder_subfolders', { p_share_token: shareToken }),
    client.rpc('get_shared_folder_sets', { p_share_token: shareToken }),
  ]);
  if (foldersRes.error) throw classifySupabaseError(foldersRes.error, 'load this shared folder');
  // Showing the folder as empty would be wrong, so this is an error too.
  if (setsRes.error) throw classifySupabaseError(setsRes.error, 'load this shared folder');

  const folders = ((foldersRes.data ?? []) as FolderDbRow[]).map(rowToFolder);
  if (folders.length === 0) return null;
  const folder = folders.find((f) => f.shareToken === shareToken) ?? folders[0];

  const result: SharedFolder = {
    folder,
    subfolders: folders.filter((f) => f.id !== folder.id),
    sets: ((setsRes.data ?? []) as DbRow[]).map(rowToSet),
  };
  setCachedData(cacheKey, result);
  return result;
}

// ============================================================
// One-time migration: compress oversized inline images
// ============================================================

const MIGRATE_KEY = 'studyflow_images_migrated';
const IMG_SIZE_THRESHOLD = 500 * 1024 * 1.37; // ~500 KB in base64 chars

function hasOversizedImages(html: string): boolean {
  const regex = /data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    if (match[0].length > IMG_SIZE_THRESHOLD) return true;
  }
  return false;
}

/** One-time migration: compress oversized base64 images stored on this
 *  device. Runs only once (localStorage flag). */
export async function migrateOversizedImages(): Promise<void> {
  if (localStorage.getItem(MIGRATE_KEY)) return;

  try {
    const { db, getAllSets } = await import('@/db');
    const compress = (html: string) =>
      hasOversizedImages(html) ? compressBase64InHtml(html) : Promise.resolve(html);

    for (const set of await getAllSets()) {
      if (!set.cards.some((c) => hasOversizedImages(c.term) || hasOversizedImages(c.definition))) {
        continue;
      }
      const cards = await Promise.all(
        set.cards.map(async (card) => ({
          ...card,
          term: await compress(card.term),
          definition: await compress(card.definition),
        })),
      );
      // Only the stored size changes, so this is not an edit: leave updatedAt
      // alone, and skip the set if it was edited while compressing.
      await db.transaction('rw', db.sets, async () => {
        const current = await db.sets.get(set.id);
        if (current && current.updatedAt === set.updatedAt) await db.sets.put({ ...current, cards });
      });
    }

    // Only after every set succeeded, so a failure is retried next launch.
    localStorage.setItem(MIGRATE_KEY, '1');
  } catch (err) {
    console.error('Image migration failed:', err);
  }
}
