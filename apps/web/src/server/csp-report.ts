/**
 * CSP violation reports (report-uri and the Reporting API). Browsers send page URLs, blocked URLs and script samples,
 * which can carry personal data in query strings, so only a summary is kept: directive, blocked origin (or keyword
 * such as 'inline' / 'eval'), page path without the query, and disposition. Logging is rate-limited per process.
 */
export interface CspViolationSummary {
  directive: string;
  blocked: string;
  page: string;
  disposition: string;
}

const short = (v: unknown, max = 60) => (typeof v === 'string' ? v.slice(0, max) : '');

function originOrKeyword(v: unknown): string {
  const s = short(v, 2000);
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.origin === 'null' ? `${u.protocol}` : u.origin;
  } catch {
    return s.replace(/[^a-z-]/gi, '').slice(0, 20); // 'inline', 'eval', 'self', 'data', 'blob'
  }
}

function pathOnly(v: unknown): string {
  try {
    return new URL(short(v, 2000)).pathname.slice(0, 120);
  } catch {
    return '';
  }
}

function one(r: Record<string, unknown>, legacy: boolean): CspViolationSummary {
  return legacy
    ? {
        directive: short(r['effective-directive'] ?? r['violated-directive']),
        blocked: originOrKeyword(r['blocked-uri']),
        page: pathOnly(r['document-uri']),
        disposition: short(r.disposition, 10),
      }
    : {
        directive: short(r.effectiveDirective),
        blocked: originOrKeyword(r.blockedURL),
        page: pathOnly(r.documentURL),
        disposition: short(r.disposition, 10),
      };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function summariseCspReport(body: unknown): CspViolationSummary[] {
  if (isObj(body) && isObj(body['csp-report'])) return [one(body['csp-report'], true)];
  if (Array.isArray(body)) {
    return body
      .filter((r): r is Record<string, unknown> => isObj(r) && r.type === 'csp-violation' && isObj(r.body))
      .slice(0, 20)
      .map((r) => one(r.body as Record<string, unknown>, false));
  }
  return [];
}

/**
 * Fixed-window limiter per key (client IP bucket): at most `limit` per `windowMs` for each key. Memory stays bounded:
 * when more than `maxKeys` keys are tracked the map is cleared (a flood of fresh IPs only resets the counts).
 */
export function cspReportLimiter(limit: number, windowMs: number, maxKeys = 10_000): (key: string, nowMs?: number) => boolean {
  const seen = new Map<string, { start: number; used: number }>();
  return (key, nowMs = Date.now()) => {
    let e = seen.get(key);
    if (!e || nowMs - e.start >= windowMs) {
      if (!e && seen.size >= maxKeys) seen.clear();
      e = { start: nowMs, used: 0 };
      seen.set(key, e);
    }
    e.used++;
    return e.used <= limit;
  };
}

/** Reads a request body as text, stopping (null) as soon as it passes `maxBytes`, whatever Content-Length says. */
export async function readCapped(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<string | null> {
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(all);
}
