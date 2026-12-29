import { useAuthStore } from '@/stores/useAuthStore';

// ============================================================
// App-level cloud pull. Sets/folders are pulled once when a user signs in
// (or auth restores a session), and again when the tab becomes visible after
// a while away or the connection returns, instead of on every page mount.
// The stores dedupe and throttle, and a pull is a small query unless
// something changed. Stores are imported lazily so anonymous visitors (e.g.
// shared links) never download the Dexie/sync code for this.
// ============================================================

const REFRESH_AFTER_HIDDEN_MS = 60 * 1000;

const loadStores = async () => {
  const [{ useSetStore }, { useFolderStore }] = await Promise.all([
    import('@/stores/useSetStore'),
    import('@/stores/useFolderStore'),
  ]);
  return { sets: useSetStore.getState(), folders: useFolderStore.getState() };
};

async function pullAll(force: boolean): Promise<void> {
  const { sets, folders } = await loadStores();
  await Promise.all([sets.loadSets({ force }), folders.loadFolders({ force })]);
}

/** Show the library of whoever is signed in now, and nobody else's. */
async function switchUser(userId: string | null): Promise<void> {
  const { sets, folders } = await loadStores();
  const { resetSyncQueue } = await import('@/lib/syncEngine');
  resetSyncQueue();
  await Promise.all([sets.reloadLocal(), folders.reloadLocal()]);
  if (userId) await pullAll(true);
}

/** Starts the listeners; returns a cleanup function. */
export function startCloudBootstrap(): () => void {
  let lastUserId: string | null = null;
  let hiddenAt: number | null = null;

  const onUser = (userId: string | null) => {
    if (userId === lastUserId) return;
    lastUserId = userId;
    void switchUser(userId);
  };
  onUser(useAuthStore.getState().user?.id ?? null);
  const unsubscribe = useAuthStore.subscribe((state) => onUser(state.user?.id ?? null));

  const onVisibility = () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      return;
    }
    const awayLong = hiddenAt !== null && Date.now() - hiddenAt > REFRESH_AFTER_HIDDEN_MS;
    hiddenAt = null;
    if (awayLong && useAuthStore.getState().user) void pullAll(true);
  };
  const onOnline = () => {
    if (useAuthStore.getState().user) void pullAll(true);
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', onOnline);

  return () => {
    unsubscribe();
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onOnline);
  };
}
