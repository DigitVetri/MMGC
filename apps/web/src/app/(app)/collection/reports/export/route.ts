// Owner: Stage 6 track F. GET: the ageing or performance report as .xlsx (filters / dates only in the query; no customer
// data in the URL). Cross-site requests are refused; scoped and audited in the service.
import { randomBytes } from 'node:crypto';
import { getTranslations } from 'next-intl/server';
import { AGEING_BUCKETS, isIsoDate, isUuid } from '@mmgc/domain';
import { exportCollectionReport } from '@mmgc/collection';
import { DomainError, ForbiddenError, ValidationError, errorSummary } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { authenticateRoute } from '@/server/documents';

export const dynamic = 'force-dynamic';

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

export async function GET(req: Request) {
  if (req.headers.get('sec-fetch-site') === 'cross-site') return text('Forbidden', 403);
  const auth = await authenticateRoute('collection.reports');
  if (!auth.ok) return text(auth.message, auth.status);
  const q = new URL(req.url).searchParams;
  const t = await getTranslations('collection.reports');
  const id = (k: string) => { const v = q.get(k); return v && isUuid(v) ? v : undefined; };
  const kind = q.get('kind') === 'PERFORMANCE' ? 'PERFORMANCE' : 'AGEING';
  const collector = q.get('collectorStaffId');
  const band = q.get('band');
  try {
    const { fileName, bytes } = await exportCollectionReport(getDb(), auth.user.actor, {
      kind,
      filters: {
        concernId: id('concernId'), branchId: id('branchId'), schemeId: id('schemeId'), loanType: q.get('loanType') && /^[A-Z_]{2,20}$/.test(q.get('loanType')!) ? q.get('loanType')! : undefined,
        collectorStaffId: collector === 'POOL' || (collector && isUuid(collector)) ? collector : undefined, band: band && /^\d+$/.test(band) ? Number(band) : undefined,
      },
      from: isIsoDate(q.get('from') ?? '') ? q.get('from')! : undefined, to: isIsoDate(q.get('to') ?? '') ? q.get('to')! : undefined,
      labels: {
        sheet: kind === 'AGEING' ? t('ageing') : t('performance'), total: t('cols.total'),
        buckets: Object.fromEntries(AGEING_BUCKETS.map((b) => [b, t(`buckets.${b}`)])) as Record<(typeof AGEING_BUCKETS)[number], string>,
        columns: {
          loanNo: t('cols.loan'), customer: t('cols.customer'), cid: 'CID', type: t('f.type'), concern: t('f.concern'), scheme: t('f.scheme'), collector: t('cols.collector'), band: t('cols.band'),
          due: t('cols.due'), collected: t('cols.collected'), collectedPct: t('cols.pct'), target: t('cols.target'), promisesMade: t('cols.promisesMade'), promisesKept: t('cols.promisesKept'),
          promised: t('cols.promised'), promisePaid: t('cols.promisePaid'), avgDays: t('cols.avgDays'), followUps: t('cols.followUps'), upToDate: t('cols.upToDate'),
        },
      },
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
    console.error('[collection-report-export] unexpected error', { ref, error: errorSummary(e) });
    return text(`Something went wrong (ref ${ref}).`, 500);
  }
}
