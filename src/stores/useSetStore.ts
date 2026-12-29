import { create } from 'zustand';
import type { StudySet } from '@/types';
import { changeSet, getAllSets, removeLocal } from '@/db';
import { pullSets, queueSync, type QueueOptions } from '@/lib/syncEngine';
import { announceChange, emitLocalChange, onLocalChange } from '@/lib/localChanges';
import { isVisibleToActiveUser, reloadActiveUser } from '@/lib/activeUser';
import { clearDraft, readDrafts } from '@/lib/drafts';
import { applyContent, contentOf, mergeContent, type SetContent } from '@/lib/setMerge';
import { isSupabaseConfigured } from '@/lib/supabase';
import { useAuthStore } from '@/stores/useAuthStore';

function isSetVisible(set: StudySet): boolean {
  return !set.hiddenReason && isVisibleToActiveUser(set.userId);
}

function sortSets(sets: StudySet[]): StudySet[] {
  return [...sets].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Resolve the signed-in user, waiting for auth initialization if needed. */
export async function resolveAuthUser(): Promise<ReturnType<typeof useAuthStore.getState>['user']> {
  const auth = useAuthStore.getState();
  if (auth.user || !auth.loading) return auth.user;
  return new Promise((resolve) => {
    const unsub = useAuthStore.subscribe((state) => {
      if (!state.loading) {
        unsub();
        resolve(state.user);
      }
    });
  });
}

/** Pages call loadSets() on mount; without this every navigation to Home or
 *  Stats re-ran a full cloud pull. Pulls are deduped while in flight and
 *  skipped when the same user pulled within this window (force overrides). */
const CLOUD_PULL_TTL_MS = 60_000;
let setsHydrated = false;
let localLoadInFlight: Promise<void> | null = null;
let cloudPull: { userId: string; done: Promise<void> } | null = null;
let lastCloudPull: { userId: string; at: number } | null = null;

export interface LoadOptions {
  /** Pull from the cloud even if a recent pull happened (still deduped). */
  force?: boolean;
}

interface SetStore {
  sets: StudySet[];
  loading: boolean;
  searchQuery: string;

  /** Read this device's copy, once per session. */
  hydrate: () => Promise<void>;
  loadSets: (options?: LoadOptions) => Promise<void>;
  /** Re-read this device's copy, e.g. after a different user signed in. */
  reloadLocal: () => Promise<void>;
  addSet: (set: StudySet) => Promise<void>;
  /** `background: true` marks a study-progress write: it never brings a
   *  deleted set back, and uploads less often than an edit. */
  updateSet: (set: StudySet, options?: QueueOptions) => Promise<void>;
  /** Save what the editor changed since `base`, merged into the stored copy,
   *  so edits, folder moves and study progress made meanwhile all survive. */
  saveEdits: (id: string, base: SetContent, edited: SetContent) => Promise<StudySet>;
  /** Rename or move a set without touching anything else in it. */
  patchDetails: (id: string, patch: Pick<StudySet, 'title'> | { folderId?: string }) => Promise<void>;
  removeSet: (id: string) => Promise<void>;
  setSearchQuery: (query: string) => void;
}

/** Fold in edits from a page that closed before it could save them. */
async function recoverDrafts(): Promise<void> {
  for (const { id, base, edited } of readDrafts()) {
    try {
      await changeSet(id, 'content', (current) =>
        current
          ? {
              ...applyContent(current, mergeContent(base, edited, current).content),
              updatedAt: Date.now(),
            }
          : null,
      );
      clearDraft(id);
    } catch (error) {
      console.error('Could not recover unsaved edits', error);
    }
  }
}

export const useSetStore = create<SetStore>((set, get) => {
  /** Put the saved copy in the store unless it already has a newer one. */
  const show = (saved: StudySet) => {
    const existing = get().sets.find((s) => s.id === saved.id);
    if (existing && existing.updatedAt > saved.updatedAt) return;
    const others = get().sets.filter((s) => s.id !== saved.id);
    set({ sets: isSetVisible(saved) ? sortSets([...others, saved]) : others });
  };

  onLocalChange((change) => {
    if (change.kind !== 'set') return;
    if (change.value) show(change.value);
    else set({ sets: get().sets.filter((s) => s.id !== change.id) });
  });

  const commit = (saved: StudySet, options?: QueueOptions) => {
    show(saved);
    announceChange('set', saved.id);
    queueSync('set', saved.id, options);
  };

  const signedInId = () => useAuthStore.getState().user?.id;

  return {
    sets: [],
    loading: false,
    searchQuery: '',

    reloadLocal: async () => {
      reloadActiveUser();
      if (!setsHydrated) await recoverDrafts();
      const sets = await getAllSets();
      set({ sets: sortSets(sets.filter(isSetVisible)) });
      setsHydrated = true;
    },

    hydrate: async () => {
      // Local hydration happens once per session: after it, every write goes
      // through this store, so re-reading IndexedDB on each page visit only
      // cost a structured clone of every set (and a new `sets` identity).
      if (setsHydrated) return;
      localLoadInFlight ??= (async () => {
        set({ loading: true });
        try {
          await get().reloadLocal();
        } finally {
          set({ loading: false });
          localLoadInFlight = null;
        }
      })();
      await localLoadInFlight;
    },

    loadSets: async (options?: LoadOptions) => {
      await get().hydrate();

      // Local sets are on screen already; the rest is background work.
      if (!isSupabaseConfigured()) return;
      const user = await resolveAuthUser();
      if (!user) return;

      if (cloudPull?.userId === user.id) return cloudPull.done;
      const fresh =
        lastCloudPull?.userId === user.id && Date.now() - lastCloudPull.at < CLOUD_PULL_TTL_MS;
      if (fresh && !options?.force) return;

      const done = (async () => {
        try {
          await pullSets(user.id);
          lastCloudPull = { userId: user.id, at: Date.now() };
        } catch (error) {
          // Offline or signed out: local sets stay on screen, and the next
          // visit, reconnect or tab focus tries again.
          console.warn('Could not refresh sets from the cloud:', error);
        } finally {
          cloudPull = null;
        }
      })();
      cloudPull = { userId: user.id, done };
      return done;
    },

    addSet: async (newSet: StudySet) => {
      const userId = newSet.userId ?? signedInId();
      const saved = await changeSet(newSet.id, 'content', () => ({ ...newSet, userId }));
      if (saved) commit(saved);
    },

    updateSet: async (updated: StudySet, options?: QueueOptions) => {
      const saved = await changeSet(
        updated.id,
        options?.background ? 'progress' : 'content',
        (current) => {
          if (options?.background) {
            // Studying never changes what the cards say, so keep the stored
            // text even if the study screen started from an older copy.
            if (!current) return null;
            const progress = applyContent(updated, contentOf(current));
            return { ...progress, userId: current.userId, shareToken: current.shareToken };
          }
          const userId = updated.userId || current?.userId || signedInId();
          return { ...updated, userId, shareToken: current?.shareToken ?? updated.shareToken };
        },
      );
      if (saved) commit(saved, options);
    },

    saveEdits: async (id, base, edited) => {
      const saved = await changeSet(id, 'content', (current) => {
        if (!current) return null;
        const { content } = mergeContent(base, edited, current);
        return {
          ...applyContent(current, content),
          userId: current.userId || signedInId(),
          updatedAt: Date.now(),
        };
      });
      if (!saved) throw new Error('This set no longer exists on this device.');
      commit(saved);
      return saved;
    },

    patchDetails: async (id, patch) => {
      const saved = await changeSet(id, 'content', (current) =>
        current
          ? {
              ...current,
              ...patch,
              userId: current.userId || signedInId(),
              updatedAt: Date.now(),
            }
          : null,
      );
      if (saved) commit(saved);
    },

    removeSet: async (id: string) => {
      const target = get().sets.find((s) => s.id === id);
      const owner = target?.userId || signedInId();
      await removeLocal('set', id, { cloudOwner: owner, reason: 'deleted' });
      emitLocalChange({ kind: 'set', id, value: null });
      // Same queue as uploads, so the delete always runs after an upload that
      // is already on its way and cannot be undone by it.
      queueSync('set', id);
    },

    setSearchQuery: (query: string) => {
      set({ searchQuery: query });
    },
  };
});
