const BASE = 'http://local.invalid';

/** Post-login redirect target: same-site paths only, otherwise '/'. */
export function safeNext(n: string): string {
  if (!n || !n.startsWith('/')) return '/';
  // Backslashes, control characters and whitespace let browsers read "/\evil.com" or "/<TAB>/evil.com" as off-site.
  if (/[\\\s]/.test(n) || [...n].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return '/';
  let u: URL;
  try {
    u = new URL(n, BASE);
  } catch {
    return '/';
  }
  if (u.origin !== BASE) return '/';
  let decoded = u.pathname;
  try {
    decoded = decodeURIComponent(u.pathname);
  } catch {
    return '/';
  }
  if (decoded.includes('\\') || decoded.startsWith('//')) return '/';
  if (u.pathname.startsWith('/login')) return '/';
  return u.pathname + u.search + u.hash;
}

/**
 * Where to continue after registering a customer from another screen (e.g. the gold-loan journey's
 * "/customers/new?next=/loans/new?service=gold"): the safe `next` with customer=<new id> set, or null (no continue).
 */
export function nextWithCustomer(next: string | undefined | null, customerId: string): string | null {
  const n = safeNext(next ?? '');
  if (n === '/') return null;
  const u = new URL(n, BASE);
  u.searchParams.set('customer', customerId);
  return u.pathname + u.search + u.hash;
}
