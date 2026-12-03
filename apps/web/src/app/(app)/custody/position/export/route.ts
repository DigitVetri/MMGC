// Owner: Stage 4 track D. GET: the gold position as .xlsx (exportPosition; branch and date only in the query, no personal data).
// goldPosition.view (branch-scoped in the service), audited there. A download link is a GET without an Origin header,
// so a cross-site request is refused by Sec-Fetch-Site instead (a third-party page cannot make staff browsers write
// audit rows). Every word in the workbook comes from messages/en/goldPosition.json.
import { randomBytes } from 'node:crypto';
import { getTranslations } from 'next-intl/server';
import { exportPosition, type PositionExportLabels } from '@mmgc/custody';
import { GOLD_LOT_STATUSES, isIsoDate, isUuid, todayIST } from '@mmgc/domain';
import { dayLabel } from '@mmgc/lending';
import { DomainError, ForbiddenError, ValidationError, errorSummary, listBranches } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { authenticateRoute } from '@/server/documents';
import { FIXED_KEYS, fixedMessageKey } from '../_lib/position-view-model';

export const dynamic = 'force-dynamic';

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

export async function GET(req: Request) {
  const t = await getTranslations('goldPosition');
  if (req.headers.get('sec-fetch-site') === 'cross-site') return text(t('export.failed'), 403);
  const auth = await authenticateRoute('goldPosition.view');
  if (!auth.ok) return text(auth.message, auth.status);
  const url = new URL(req.url);
  const today = todayIST();
  const asOfParam = url.searchParams.get('asOf');
  const asOf = asOfParam && isIsoDate(asOfParam) ? asOfParam : today;
  const branchParam = url.searchParams.get('branch');
  const branchId = branchParam && isUuid(branchParam) ? branchParam : null;
  try {
    const db = getDb();
    const branch = branchId ? (await listBranches(db)).find((b) => b.id === branchId) : null;
    if (branchId && !branch) return text(t('export.failed'), 404);
    const tx = await getTranslations('goldPosition.export');
    const labels: PositionExportLabels = {
      sheetSummary: tx('sheetSummary'), sheetLots: tx('sheetLots'),
      // The holdings are today's; only the rates are of asOf (final review minor 7).
      title: branch ? tx('titleBranch', { today: dayLabel(today), date: dayLabel(asOf), branch: branch.name }) : tx('title', { today: dayLabel(today), date: dayLabel(asOf) }),
      rateAt: t('rate.at', { date: '{date}' }), rateOlder: t('rate.older', { date: '{date}' }), rateNone: t('rate.none', { date: '{date}' }),
      importedLine: tx('importedTemplate', { count: '{count}' }),
      sections: { location: t('sections.location'), concern: t('sections.concern'), purity: t('sections.purity'), status: t('sections.status'), other: t('sections.other') },
      columns: {
        group: t('columns.group'), count: t('columns.lots'), netGrams: `${t('columns.net')} (g)`, valueRupees: `${t('columns.value')} (₹)`, lotNo: t('drill.lot'),
        place: t('drill.place'), concern: t('sections.concern'), loanSubHead: t('drill.loan'), status: t('drill.status'), frozen: t('drill.frozen'), purities: tx('purities'),
      },
      fixed: Object.fromEntries([...FIXED_KEYS].map((k) => [k, t(fixedMessageKey(k)!)])),
      statuses: Object.fromEntries(GOLD_LOT_STATUSES.map((s) => [s, t(`statuses.${s}`)])),
      yes: tx('yes'), notValued: t('notValued'),
    };
    const { fileName, bytes } = await exportPosition(db, auth.user.actor, { asOf, branchId, labels });
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (e) {
    if (e instanceof ForbiddenError) return text(e.message, 403);
    if (e instanceof ValidationError) return text(e.message, 400);
    if (e instanceof DomainError) return text(e.message, 409);
    const ref = randomBytes(4).toString('hex').toUpperCase();
    console.error('[position-export] unexpected error', { ref, error: errorSummary(e) });
    return text((await getTranslations('common'))('unexpectedErrorRef', { ref }), 500);
  }
}
