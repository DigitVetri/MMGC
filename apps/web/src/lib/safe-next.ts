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
