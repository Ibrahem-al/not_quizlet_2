// ============================================================
// Whose library this device is showing. IndexedDB can hold sets from more
// than one account, and mixing them is what used to create rejected uploads
// and "(Shared copy)" duplicates.
// ============================================================

const KEY = 'sf_active_user';

let current: string | null | undefined;

/** User id, '' after an explicit sign-out, or null when never recorded. */
function read(): string | null {
  if (current === undefined) {
    try {
      current = localStorage.getItem(KEY);
    } catch {
      current = null;
    }
  }
  return current;
}

/** Pass '' on an explicit sign-out. A session that merely expired keeps the
 *  last user, so their sets stay readable until they sign in again. */
export function setActiveUser(userId: string): void {
  current = userId;
  try {
    localStorage.setItem(KEY, userId);
  } catch {
    // storage unavailable: remembered for this visit only
  }
}

/** Another tab signed in or out. */
export function reloadActiveUser(): void {
  current = undefined;
}

/** Items without an owner were made before signing in and belong to whoever
 *  is using the device. */
export function isVisibleToActiveUser(ownerId: string | undefined): boolean {
  const active = read();
  return !ownerId || active === null || ownerId === active;
}
