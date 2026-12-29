import { create } from 'zustand';
import type { User, Session } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { setActiveUser } from '@/lib/activeUser';

interface AuthStore {
  user: User | null;
  session: Session | null;
  loading: boolean;

  setUser: (user: User | null, session: Session | null) => void;
  signOut: () => Promise<void>;
  initialize: () => Promise<void>;
}

let listening = false;

export const useAuthStore = create<AuthStore>((set, get) => ({
  user: null,
  session: null,
  loading: true,

  setUser: (user: User | null, session: Session | null) => {
    if (user) setActiveUser(user.id);
    // Token refreshes return a new object for the same person; keeping the
    // old one stops the whole app re-rendering (and re-pulling) every hour.
    const current = get().user;
    const same = current && user && current.id === user.id && current.updated_at === user.updated_at;
    set({ user: same ? current : user, session });
  },

  signOut: async () => {
    if (supabase) {
      // Send edits that are still waiting while the session can save them.
      if (get().user) {
        const { drainSyncQueue } = await import('@/lib/syncEngine');
        await drainSyncQueue();
      }
      const { error } = await supabase.auth.signOut();
      // Offline or already expired: still end the session on this device.
      if (error) await supabase.auth.signOut({ scope: 'local' });
    }
    setActiveUser('');
    set({ user: null, session: null });
  },

  initialize: async () => {
    set({ loading: true });
    try {
      if (!supabase) {
        set({ user: null, session: null });
        return;
      }

      const {
        data: { session },
      } = await supabase.auth.getSession();
      get().setUser(session?.user ?? null, session ?? null);

      // Follow refreshes, expiry, and sign-in or sign-out in another tab.
      if (!listening) {
        listening = true;
        supabase.auth.onAuthStateChange((event, next) => {
          if (event === 'INITIAL_SESSION') return;
          get().setUser(next?.user ?? null, next ?? null);
        });
      }
    } finally {
      set({ loading: false });
    }
  },
}));
