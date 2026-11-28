import 'server-only';

export interface RedirectTarget {
  url: string;
  type: 'push' | 'replace';
  /** 307 = redirect(), 308 = permanentRedirect(), 303 = a redirect Next issues after a server action. */
  status: 303 | 307 | 308;
}

/**
 * The destination of the error Next.js throws for redirect()/permanentRedirect(), or null for any other value.
 * Mirrors Next's own isRedirectError / getURLFromRedirectError (next/dist/client/components/redirect*.js), which are not
 * public API: digest = `NEXT_REDIRECT;<type>;<url>;<status>;` (the url may itself contain ';').
 * redirect-target.test.ts checks this against errors thrown by the real redirect(), so a Next upgrade that changes the
 * format fails a test instead of silently breaking replays.
 */
export function redirectTarget(e: unknown): RedirectTarget | null {
  if (typeof e !== 'object' || e === null || !('digest' in e) || typeof e.digest !== 'string') return null;
  const parts = e.digest.split(';');
  const [code, type] = parts;
  const status = Number(parts.at(-2));
  if (code !== 'NEXT_REDIRECT' || (type !== 'push' && type !== 'replace') || parts.length < 5) return null;
  if (status !== 303 && status !== 307 && status !== 308) return null;
  return { url: parts.slice(2, -2).join(';'), type, status };
}
