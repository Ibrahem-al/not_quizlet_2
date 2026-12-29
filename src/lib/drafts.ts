import type { SetContent } from '@/lib/setMerge';

// ============================================================
// IndexedDB writes are asynchronous, so a page that is closing can be gone
// before one finishes. localStorage is written on the spot: unsaved edits are
// put there first and folded in the next time the app opens.
// ============================================================

const PREFIX = 'sf_draft:';

export interface Draft {
  id: string;
  base: SetContent;
  edited: SetContent;
}

export function writeDraft(draft: Draft): void {
  try {
    localStorage.setItem(PREFIX + draft.id, JSON.stringify(draft));
  } catch {
    // Too large or storage blocked: the normal save is still attempted.
  }
}

export function clearDraft(id: string): void {
  try {
    localStorage.removeItem(PREFIX + id);
  } catch {
    // storage blocked
  }
}

export function readDrafts(): Draft[] {
  const drafts: Draft[] = [];
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(PREFIX)) continue;
      try {
        drafts.push(JSON.parse(localStorage.getItem(key)!) as Draft);
      } catch {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // storage blocked
  }
  return drafts;
}
