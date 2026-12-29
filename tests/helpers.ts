import { vi } from 'vitest';
import type { Card, Folder, StudySet } from '@/types';
import { FakeCloud } from './fakeCloud';

export const card = (id: string, term = id, definition = `def ${id}`, extra: Partial<Card> = {}): Card => ({
  id, term, definition, difficulty: 0, repetition: 0, interval: 0, efFactor: 2.5, nextReviewDate: 0, history: [], ...extra,
});
export const reviewed = (c: Card, date: number): Card => ({
  ...c, repetition: 1, interval: 1, history: [...c.history, { date, quality: 5, timeSpent: 1, mode: 'learn' }],
});
export const makeSet = (id: string, extra: Partial<StudySet> = {}): StudySet => ({
  id, title: `Set ${id}`, description: '', createdAt: 1, updatedAt: 1000, tags: [], cards: [card('a'), card('b')],
  lastStudied: 0, studyStats: { totalSessions: 0, averageAccuracy: 0, streakDays: 0 }, visibility: 'private', ...extra,
});
export const makeFolder = (id: string, extra: Partial<Folder> = {}): Folder => ({
  id, userId: '', name: id, description: '', color: 'blue', createdAt: 1, updatedAt: 1000, ...extra,
});
export const setRow = (s: StudySet, user: string) => ({
  id: s.id, user_id: user, title: s.title, description: s.description, tags: s.tags, cards: s.cards,
  created_at: s.createdAt, updated_at: s.updatedAt, last_studied: s.lastStudied, study_stats: s.studyStats,
  visibility: s.visibility, folder_id: s.folderId ?? null, share_token: s.shareToken ?? null,
});

/** One browser: its own app modules and database, sharing `cloud`. */
export async function openDevice(cloud: FakeCloud, storage?: { idb: IDBFactory }) {
  const { IDBFactory: Factory } = await import('fake-indexeddb');
  const idb = storage?.idb ?? new Factory();
  vi.resetModules();
  const { Dexie } = await import('dexie');
  Dexie.dependencies.indexedDB = idb;
  vi.doMock('@/lib/supabase', () => ({ supabase: cloud.client, isSupabaseConfigured: () => true }));

  const [dbm, engine, auth, sets, folders, sharing, cloudSync, active, library, notices] = await Promise.all([
    import('@/db'), import('@/lib/syncEngine'), import('@/stores/useAuthStore'), import('@/stores/useSetStore'),
    import('@/stores/useFolderStore'), import('@/lib/sharing'), import('@/lib/cloudSync'), import('@/lib/activeUser'),
    import('@/lib/libraryActions'), import('@/stores/useNameNoticeStore'),
  ]);
  const signIn = async (id: string | null) => {
    cloud.sessionUser = id;
    engine.resetSyncQueue();
    active.setActiveUser(id ?? '');
    auth.useAuthStore.setState({ user: id ? ({ id } as never) : null, loading: false });
    await sets.useSetStore.getState().reloadLocal();
    await folders.useFolderStore.getState().reloadLocal();
  };
  const pull = async () => {
    await folders.useFolderStore.getState().loadFolders({ force: true });
    await sets.useSetStore.getState().loadSets({ force: true });
  };
  /** Pull and upload until nothing is left to do. */
  const sync = async () => {
    for (let i = 0; i < 3; i += 1) {
      await pull();
      await engine.drainSyncQueue(10_000);
      await engine.drainSyncQueue(10_000);
    }
  };
  return {
    idb, db: dbm.db, dbm, engine, sharing, cloudSync, library, signIn, pull, sync,
    get store() { return sets.useSetStore.getState(); },
    get folders() { return folders.useFolderStore.getState(); },
    set: (id: string) => sets.useSetStore.getState().sets.find((s) => s.id === id),
    folder: (id: string) => folders.useFolderStore.getState().folders.find((f) => f.id === id),
    /** Names the user was told about, and forget them. */
    told: () => {
      const store = notices.useNameNoticeStore.getState();
      store.clear();
      return store.notices.map((n) => n.name);
    },
    status: () => engine.useSyncStatusStore.getState(),
  };
}
export type Device = Awaited<ReturnType<typeof openDevice>>;
