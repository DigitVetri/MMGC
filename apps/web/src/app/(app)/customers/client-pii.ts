/*
 * Personal data the customers screens keep in the browser: registration drafts (localStorage, per staff member) and
 * the customers search text (sessionStorage). Exported for T7's sign-out hook: call `clearClientPii(localStorage,
 * sessionStorage)` on logout. The customers pages also call `ensureClientPiiOwner` so a different staff member on a
 * shared device never sees the previous person's drafts or search.
 */

type KeyedStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key'> & { readonly length: number };

export const REGISTRATION_KEY_PREFIX = 'mmgc.registration.';
export const CUSTOMERS_SEARCH_KEY = 'mmgc.customers.search';
/** The shell search box's hand-over to /search (lib/global-search.ts GLOBAL_SEARCH_KEY; kept equal by a test). */
export const GLOBAL_SEARCH_KEY = 'mmgc.search.global';
/** Staff id of whoever last used the customers screens on this device. */
export const CLIENT_PII_OWNER_KEY = 'mmgc.customers.owner';

function removeWhere(storage: KeyedStorage | null, match: (key: string) => boolean): void {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k !== null && match(k)) keys.push(k);
    }
    for (const k of keys) storage.removeItem(k);
  } catch {
    // Blocked storage: nothing was kept there either.
  }
}

const isClientPii = (k: string) => k.startsWith(REGISTRATION_KEY_PREFIX) || k === CUSTOMERS_SEARCH_KEY || k === GLOBAL_SEARCH_KEY;

/** Removes every registration draft and the search texts. Safe to call with blocked or missing storage. */
export function clearClientPii(local: KeyedStorage | null, session: KeyedStorage | null): void {
  removeWhere(local, isClientPii);
  removeWhere(session, isClientPii);
}

/** When the signed-in staff member differs from the last one on this device, clear first; then record the owner. */
export function ensureClientPiiOwner(local: KeyedStorage | null, session: KeyedStorage | null, staffId: string): void {
  try {
    const owner = local?.getItem(CLIENT_PII_OWNER_KEY) ?? null;
    if (owner !== staffId) {
      clearClientPii(local, session);
      local?.setItem(CLIENT_PII_OWNER_KEY, staffId);
    }
  } catch {
    clearClientPii(local, session);
  }
}

/** Browser storages, or null where blocked (private mode, SSR). */
export function browserStorages(): { local: Storage | null; session: Storage | null } {
  const get = (f: () => Storage) => { try { return f(); } catch { return null; } };
  return { local: get(() => window.localStorage), session: get(() => window.sessionStorage) };
}
