import { create } from 'zustand';
import type { Folder } from '@/types';
import { changeFolder, getAllFolders, removeLocal } from '@/db';
import { pullFolders, queueSync } from '@/lib/syncEngine';
import { announceChange, emitLocalChange, onLocalChange } from '@/lib/localChanges';
import { isVisibleToActiveUser, reloadActiveUser } from '@/lib/activeUser';
import { isSupabaseConfigured } from '@/lib/supabase';
import { useAuthStore } from '@/stores/useAuthStore';
import { resolveAuthUser, type LoadOptions } from '@/stores/useSetStore';

const CLOUD_PULL_TTL_MS = 60_000;
let foldersHydrated = false;
let localLoadInFlight: Promise<void> | null = null;
let cloudPull: { userId: string; done: Promise<void> } | null = null;
let lastCloudPull: { userId: string; at: number } | null = null;

function sortFolders(folders: Folder[]): Folder[] {
  return [...folders].sort((a, b) => b.updatedAt - a.updatedAt);
}

interface FolderStore {
  folders: Folder[];

  /** Read this device's copy, once per session. */
  hydrate: () => Promise<void>;
  loadFolders: (options?: LoadOptions) => Promise<void>;
  /** Re-read this device's copy, e.g. after a different user signed in. */
  reloadLocal: () => Promise<void>;
  addFolder: (folder: Folder) => Promise<void>;
  updateFolder: (folder: Folder) => Promise<void>;
  /** Change some fields of the stored copy. */
  patchFolder: (id: string, patch: Partial<Folder>) => Promise<void>;
  /** Removes only the folder itself: see deleteFolder in libraryActions. */
  removeFolder: (id: string) => Promise<void>;
}

export const useFolderStore = create<FolderStore>((set, get) => {
  const show = (saved: Folder) => {
    const existing = get().folders.find((f) => f.id === saved.id);
    if (existing && existing.updatedAt > saved.updatedAt) return;
    const others = get().folders.filter((f) => f.id !== saved.id);
    set({
      folders: isVisibleToActiveUser(saved.userId) ? sortFolders([...others, saved]) : others,
    });
  };

  const hide = (id: string) =>
    set({ folders: get().folders.filter((f) => f.id !== id) });

  onLocalChange((change) => {
    if (change.kind !== 'folder') return;
    if (change.value) show(change.value);
    else hide(change.id);
  });

  const save = async (folder: Folder) => {
    const userId = folder.userId || useAuthStore.getState().user?.id || '';
    const saved = await changeFolder({ ...folder, userId });
    show(saved);
    announceChange('folder', saved.id);
    queueSync('folder', saved.id);
  };

  return {
    folders: [],

    reloadLocal: async () => {
      reloadActiveUser();
      const folders = (await getAllFolders()).filter((f) => isVisibleToActiveUser(f.userId));
      set({ folders: sortFolders(folders) });
      foldersHydrated = true;
    },

    hydrate: async () => {
      if (foldersHydrated) return;
      localLoadInFlight ??= get()
        .reloadLocal()
        .finally(() => {
          localLoadInFlight = null;
        });
      await localLoadInFlight;
    },

    loadFolders: async (options?: LoadOptions) => {
      await get().hydrate();

      if (!isSupabaseConfigured()) return;
      const user = await resolveAuthUser();
      if (!user) return;

      if (cloudPull?.userId === user.id) return cloudPull.done;
      const fresh =
        lastCloudPull?.userId === user.id && Date.now() - lastCloudPull.at < CLOUD_PULL_TTL_MS;
      if (fresh && !options?.force) return;

      const done = (async () => {
        try {
          await pullFolders(user.id);
          lastCloudPull = { userId: user.id, at: Date.now() };
        } catch (error) {
          console.warn('Could not refresh folders from the cloud:', error);
        } finally {
          cloudPull = null;
        }
      })();
      cloudPull = { userId: user.id, done };
      return done;
    },

    addFolder: save,

    updateFolder: save,

    patchFolder: async (id, patch) => {
      const current = get().folders.find((f) => f.id === id);
      if (current) await save({ ...current, ...patch, updatedAt: Date.now() });
    },

    removeFolder: async (id: string) => {
      const folder = get().folders.find((f) => f.id === id);
      const owner = folder?.userId || useAuthStore.getState().user?.id;
      await removeLocal('folder', id, { cloudOwner: owner });
      emitLocalChange({ kind: 'folder', id, value: null });
      queueSync('folder', id);
    },
  };
});
