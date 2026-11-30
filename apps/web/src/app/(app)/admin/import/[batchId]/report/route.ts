import { exportImportReportXlsx } from '@mmgc/imports';
import { NotFoundError } from '@mmgc/platform';
import { todayIST } from '@mmgc/domain';
import { getDb } from '@/server/db';
import { routeError, routeTranslations } from '@/server/documents';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/**
 * The import report as an Excel download (import.run). The URL carries only the batch id.
 * Minor 11: messages from messages/en/import.json; an unexpected error is logged as name + code + a reference only (the
 * name-and-reference pattern of every other route), never rethrown with its message.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ batchId: string }> }): Promise<Response> {
  const user = await requireUser({ permission: 'import.run' });
  const { batchId } = await params;
  try {
    const bytes = await exportImportReportXlsx(getDb(), user.actor, batchId);
    return new Response(Buffer.from(bytes), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="import-report-${todayIST()}.xlsx"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    if (e instanceof NotFoundError) return text((await routeTranslations('import'))('route.reportNotFound'), 404);
    const { status, body } = await routeError(e);
    return text(body.message, status);
  }
}
