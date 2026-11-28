/*
 * The shell's search box hands its text to /search through sessionStorage (this tab only), never the URL: a mobile
 * number or a name in a URL ends up in browser history and access logs (spec §2.8). The page then searches by POST
 * (server action). Cleared on sign-out with the rest of the client-side personal data (customers/client-pii.ts).
 */
export const GLOBAL_SEARCH_KEY = 'mmgc.search.global';
export const GLOBAL_SEARCH_MAX = 100;
/** Fired on window when the shell hands over a search while /search is already open. */
export const GLOBAL_SEARCH_EVENT = 'mmgc:global-search';

type SessionLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function stashGlobalSearch(session: SessionLike | null, text: string): boolean {
  const q = text.trim();
  if (!session || q === '' || q.length > GLOBAL_SEARCH_MAX) return false;
  try {
    session.setItem(GLOBAL_SEARCH_KEY, q);
    return true;
  } catch {
    return false;
  }
}

export function takeGlobalSearch(session: SessionLike | null): string | null {
  if (!session) return null;
  try {
    const q = session.getItem(GLOBAL_SEARCH_KEY);
    session.removeItem(GLOBAL_SEARCH_KEY);
    return q;
  } catch {
    return null;
  }
}
