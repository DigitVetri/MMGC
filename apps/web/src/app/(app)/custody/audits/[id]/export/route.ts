// Owner: Stage 4 track B. GET: one audit's report as .xlsx (exportAuditReport — getAudit's visibility rules; audited).
// The URL carries only the audit id.
import { getTranslations } from 'next-intl/server';
import { exportAuditReport } from '@mmgc/custody';
import { NotFoundError } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { routeError } from '@/server/documents';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireUser({ permission: 'custody.view' });
  const { id } = await params;
  try {
    const { fileName, bytes } = await exportAuditReport(getDb(), user.actor, id);
    return new Response(Buffer.from(bytes), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (e) {
    if (e instanceof NotFoundError) return text((await getTranslations({ locale: 'en', namespace: 'audits' }))('notFound'), 404);
    const { status, body } = await routeError(e);
    return text(body.message, status);
  }
}
