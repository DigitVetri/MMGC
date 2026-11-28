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

/** Fixed-window limiter: at most `limit` calls per `windowMs`. */
export function cspReportLimiter(limit: number, windowMs: number): (nowMs?: number) => boolean {
  let windowStart = -Infinity;
  let used = 0;
  return (nowMs = Date.now()) => {
    if (nowMs - windowStart >= windowMs) {
      windowStart = nowMs;
      used = 0;
    }
    used++;
    return used <= limit;
  };
}
