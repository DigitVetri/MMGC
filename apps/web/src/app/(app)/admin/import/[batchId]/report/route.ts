import { exportImportReportXlsx } from '@mmgc/imports';
import { NotFoundError } from '@mmgc/platform';
import { todayIST } from '@mmgc/domain';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

/** The import report as an Excel download (import.run). The URL carries only the batch id. */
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
    if (e instanceof NotFoundError) return new Response('Not found', { status: 404 });
    throw e;
  }
}
