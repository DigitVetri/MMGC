// Owner: T3. Audit pack download (documents.auditPack: COMPLIANCE, MD). A same-origin form POST (not a GET link),
// so it cannot be triggered by a link or a prefetch; streamAuditPack writes the audit row and the timeline event.
import { streamAuditPack } from '@mmgc/kyc';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3, routeError, routeTranslations } from '@/server/documents';
import { isSameOrigin, readCappedBody } from '@/server/route-guards';

/** The form carries a customer id and a reason: a few hundred bytes. */
const BODY_CAP = 16 * 1024;

export const dynamic = 'force-dynamic';

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

export async function POST(req: Request) {
  const t = await routeTranslations('documents');
  if (!isSameOrigin(req)) return text(t('errors.refused'), 403);
  const auth = await authenticateRoute('documents.auditPack');
  if (!auth.ok) return text(auth.message, auth.status);
  try {
    const raw = await readCappedBody(req.body, BODY_CAP);
    if (raw === null) return text(t('errors.refused'), 413);
    const fd = await new Response(raw, { headers: { 'content-type': req.headers.get('content-type') ?? '' } }).formData();
    const customerId = fd.get('customerId');
    const reason = fd.get('reason');
    // Streamed: one stored file at a time from S3, never the whole pack in memory (the audit row is written first).
    // C1 + m4: restricted images (identity, bank, OTHER) are in the pack only for Compliance, with this reason (counted as a reveal).
    const pack = await streamAuditPack(getDb(), await getFilesS3(), auth.user.actor, typeof customerId === 'string' ? customerId : '', {
      reason: typeof reason === 'string' ? reason : null,
    });
    return new Response(pack.stream, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${pack.filename}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    });
  } catch (e) {
    const { status, body } = await routeError(e);
    return text(body.message, status);
  }
}
