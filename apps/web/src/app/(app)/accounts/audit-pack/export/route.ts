// Stage 8 · F. GET ?from=&to= → the audit pack (.xlsx) for the period. MD, Accounts Head or Compliance; the service records
// every download. Cross-site requests are refused.
import { randomBytes } from 'node:crypto';
import { buildAuditPack } from '@mmgc/imports';
import { DomainError, ForbiddenError, ValidationError, errorSummary } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { authenticateRoute } from '@/server/documents';

export const dynamic = 'force-dynamic';
const text = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

export async function GET(req: Request) {
  if (req.headers.get('sec-fetch-site') === 'cross-site') return text('Forbidden', 403);
  const auth = await authenticateRoute('auditPack.download');
  if (!auth.ok) return text(auth.message, auth.status);
  const q = new URL(req.url).searchParams;
  try {
    const { bytes, fileName } = await buildAuditPack(getDb(), auth.user.actor, { from: q.get('from') ?? '', to: q.get('to') ?? '' });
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
    console.error('[audit-pack] unexpected error', { ref, error: errorSummary(e) });
    return text(`Something went wrong (ref ${ref}).`, 500);
  }
}
