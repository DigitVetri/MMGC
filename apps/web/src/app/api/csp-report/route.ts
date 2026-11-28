import { cspReportLimiter, summariseCspReport } from '@/server/csp-report';

const MAX_BYTES = 16 * 1024;
const allow = cspReportLimiter(30, 60_000);

/** Browsers post CSP violations here (report-uri / report-to). Unauthenticated by nature: logs a redacted summary only. */
export async function POST(req: Request): Promise<Response> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > MAX_BYTES) return new Response(null, { status: 413 });
  if (!allow()) return new Response(null, { status: 204 });
  const text = (await req.text()).slice(0, MAX_BYTES);
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 204 });
  }
  for (const v of summariseCspReport(body)) console.warn('[csp] violation', v);
  return new Response(null, { status: 204 });
}
