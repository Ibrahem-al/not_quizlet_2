import { create } from 'zustand';
import type { ItemKind } from '@/lib/folderTree';

/** A number was added to a name because the plain name was already taken. */
export interface NameNotice {
  kind: ItemKind;
  id: string;
  /** The name the user asked for. */
  wanted: string;
  /** The name it has now. */
  name: string;
}

interface NameNoticeStore {
  notices: NameNotice[];
  add: (notices: NameNotice[]) => void;
  clear: () => void;
}

/** What NameNoticeDialog is showing. */
export const useNameNoticeStore = create<NameNoticeStore>((set, get) => ({
  notices: [],
  add: (added) => {
    if (added.length === 0) return;
    const ids = added.map((n) => n.id);
    set({ notices: [...get().notices.filter((n) => !ids.includes(n.id)), ...added] });
  },
  clear: () => set({ notices: [] }),
}));
