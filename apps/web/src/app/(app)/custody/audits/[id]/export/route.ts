// Owner: Stage 4 track B. GET: one audit's report as .xlsx (exportAuditReport — getAudit's visibility rules; audited).
// The URL carries only the audit id.
import { getTranslations } from 'next-intl/server';
import { exportAuditReport, type AuditReportLabels } from '@mmgc/custody';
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
    const t = await getTranslations({ locale: 'en', namespace: 'audits' });
    const x = (k: string) => t(`excel.${k}`);
    const labels: AuditReportLabels = {
      sheetReport: x('sheetReport'), sheetPopulation: x('sheetPopulation'), audit: x('audit'), period: x('period'), status: x('status'),
      statuses: {
        SCHEDULED: t('statuses.SCHEDULED'), IN_PROGRESS: t('statuses.IN_PROGRESS'), AWAITING_COUNTERSIGN: t('statuses.AWAITING_COUNTERSIGN'),
        COMPLETED: t('statuses.COMPLETED'), CANCELLED: t('statuses.CANCELLED'),
      },
      inScope: x('inScope'), sampled: x('sampled'), seedHash: x('seedHash'), seed: x('seed'), seedHidden: x('seedHidden'), startedBy: x('startedBy'),
      countersignedBy: x('countersignedBy'), rederived: x('rederived'), rederivedYes: x('rederivedYes'), rederivedNo: x('rederivedNo'),
      lot: x('lot'), locker: x('locker'), result: x('result'),
      results: { MATCH: t('results.MATCH'), MISMATCH: t('results.MISMATCH'), MISSING: t('results.MISSING'), MOVED: t('results.MOVED'), NONE: t('results.NONE') },
      differenceMg: x('differenceMg'), countersigned: x('countersigned'), movedSection: x('movedSection'), sampledIn: x('sampledIn'), whereNow: x('whereNow'),
      lastEventOn: x('lastEventOn'), months: t.raw('excel.months') as string[], place: { at: t.raw('excel.placeAt') as string, with: t.raw('excel.placeWith') as string, customer: x('placeCustomer'), institution: x('placeInstitution') }, lotId: x('lotId'), rank: x('rank'), inSample: x('inSample'), yes: x('yes'), no: x('no'),
    };
    const { fileName, bytes } = await exportAuditReport(getDb(), user.actor, id, labels);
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
