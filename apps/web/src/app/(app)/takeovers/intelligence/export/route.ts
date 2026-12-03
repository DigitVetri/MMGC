// Owner: Stage 5 track E. GET: the intelligence report as .xlsx (dates and branch only in the query; no customer data).
// A cross-site request is refused by Sec-Fetch-Site (a download link is a GET without an Origin header). Audited in the service.
import { randomBytes } from 'node:crypto';
import { isIsoDate, isUuid } from '@mmgc/domain';
import { DomainError, ForbiddenError, ValidationError, errorSummary } from '@mmgc/platform';
import { exportTakeoverIntelligence } from '@mmgc/takeovers';
import { getDb } from '@/server/db';
import { authenticateRoute } from '@/server/documents';

export const dynamic = 'force-dynamic';

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

export async function GET(req: Request) {
  if (req.headers.get('sec-fetch-site') === 'cross-site') return text('Forbidden', 403);
  const auth = await authenticateRoute('takeover.intelligence.view');
  if (!auth.ok) return text(auth.message, auth.status);
  const q = new URL(req.url).searchParams;
  const from = q.get('from'); const to = q.get('to'); const branch = q.get('branch');
  try {
    const { fileName, bytes } = await exportTakeoverIntelligence(getDb(), auth.user.actor, {
      from: from && isIsoDate(from) ? from : undefined, to: to && isIsoDate(to) ? to : undefined, branchId: branch && isUuid(branch) ? branch : null,
    });
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (e) {
    if (e instanceof ForbiddenError) return text(e.message, 403);
    if (e instanceof ValidationError) return text(e.message, 400);
    if (e instanceof DomainError) return text(e.message, 409);
    const ref = randomBytes(4).toString('hex').toUpperCase();
    console.error('[takeover-intelligence-export] unexpected error', { ref, error: errorSummary(e) });
    return text(`Something went wrong (ref ${ref}).`, 500);
  }
}
