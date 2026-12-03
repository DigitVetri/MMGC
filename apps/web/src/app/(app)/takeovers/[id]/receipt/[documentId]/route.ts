// Owner: Stage 5 track A. GET /takeovers/[id]/receipt/[documentId] — a receipt photo through Stage 2's getDocumentFile
// (its permission, branch scope and view audit), after checking takeover.view for the takeover's branch and that the
// document is one of this takeover's receipts. Kept under the proxy (headers); never cached.
import { getDocumentFile } from '@mmgc/kyc';
import { and, eq, takeoverLenderLoans, takeoverReceipts, takeovers } from '@mmgc/db';
import { can } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { authenticateRoute, contentDisposition, getFilesS3, routeError } from '@/server/documents';

export const dynamic = 'force-dynamic';

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; documentId: string }> }) {
  const { id, documentId } = await params;
  const auth = await authenticateRoute('takeover.view');
  if (!auth.ok) return text(auth.message, auth.status);
  if (!UUID.test(id) || !UUID.test(documentId)) return text('Not found', 404);
  const db = getDb();
  const [row] = await db.select({ branchId: takeovers.branchId }).from(takeoverReceipts)
    .innerJoin(takeoverLenderLoans, eq(takeoverLenderLoans.id, takeoverReceipts.lenderLoanId))
    .innerJoin(takeovers, eq(takeovers.id, takeoverLenderLoans.takeoverId))
    .where(and(eq(takeovers.id, id), eq(takeoverReceipts.documentId, documentId)));
  if (!row || !can(auth.user.actor, 'takeover.view', { branchId: row.branchId })) return text('Not found', 404);
  try {
    const f = await getDocumentFile(db, await getFilesS3(), auth.user.actor, documentId);
    const headers: Record<string, string> = {
      'Content-Type': f.mime, 'Content-Disposition': contentDisposition('inline', f.name), 'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
    };
    if (f.mime.startsWith('image/')) headers['Content-Security-Policy'] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'";
    return new Response(f.bytes as Uint8Array<ArrayBuffer>, { headers });
  } catch (e) {
    const { status, body } = await routeError(e);
    return text(body.message, status);
  }
}
