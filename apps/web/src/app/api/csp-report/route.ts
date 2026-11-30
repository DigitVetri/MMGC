import { ipKey } from '@mmgc/platform';
import { cspReportLimiter, summariseCspReport } from '@/server/csp-report';
import { readCappedText } from '@/server/route-guards';
import { getRequestInfo } from '@/server/request';

const MAX_BYTES = 16 * 1024;
/** 10 reports a minute per client IP (IPv6 per /64; unknown IPs share one bucket). */
const allow = cspReportLimiter(10, 60_000);

/** Browsers post CSP violations here (report-uri / report-to). Unauthenticated by nature: logs a redacted summary only. */
export async function POST(req: Request): Promise<Response> {
  const { ip } = await getRequestInfo();
  if (!allow(ipKey(ip) ?? 'unknown')) return new Response(null, { status: 204 });
  // The body is read with a hard byte cap; Content-Length is not trusted.
  const text = await readCappedText(req.body, MAX_BYTES);
  if (text === null) return new Response(null, { status: 413 });
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 204 });
  }
  for (const v of summariseCspReport(body)) console.warn('[csp] violation', v);
  return new Response(null, { status: 204 });
}
