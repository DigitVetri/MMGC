// Minor 3: the guards every route handler that takes a request body uses (uploads, the audit pack, CSP reports), in one
// place, so the next upload route (Stage 3/4 jewel photos) reuses them instead of copying a fifth version.
// Server actions get these from Next.js itself (body limit, Origin check); route handlers must do them by hand.

/**
 * Reads a request body but stops (and cancels the stream) as soon as it passes `cap` bytes, whatever Content-Length
 * said — also for chunked bodies without one. Returns null when the body is too large.
 */
export async function readCappedBody(body: ReadableStream<Uint8Array> | null, cap: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!body) return new Uint8Array(new ArrayBuffer(0));
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}

/** readCappedBody as UTF-8 text (null when too large). */
export async function readCappedText(body: ReadableStream<Uint8Array> | null, cap: number): Promise<string | null> {
  const bytes = await readCappedBody(body, cap);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

/** Only multipart/form-data uploads are accepted by the upload routes. */
export const isMultipart = (contentType: string | null) => /^multipart\/form-data;\s*boundary=/i.test(contentType ?? '');

/**
 * CSRF check for state-changing route handlers, the rule Next.js applies to server actions: the Origin header must name
 * this app — its host equals the request's host (X-Forwarded-Host first, as set by the reverse proxy), or the Origin is
 * APP_ORIGIN. No Origin (or "null") is refused.
 */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin || origin === 'null') return false;
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  if (process.env.APP_ORIGIN) {
    try {
      if (originUrl.origin === new URL(process.env.APP_ORIGIN).origin) return true;
    } catch {
      // a malformed APP_ORIGIN is reported by the app at start; fall back to the host rule
    }
  }
  const host = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || req.headers.get('host') || new URL(req.url).host;
  return originUrl.host === host;
}
