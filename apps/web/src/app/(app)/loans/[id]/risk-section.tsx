// Stage 6 · A (loan page slot): the loan's latest revaluation — gold value at today's rate, owed, LTV and band; the
// customer's LTV across all gold loans; an open band task. For risk.view holders; nothing until the loan is revalued.
import { getFormatter, getTranslations } from 'next-intl/server';
import { formatBps, formatINR } from '@mmgc/domain';
import Link from 'next/link';
import { liveMarginCallOf, riskSettings, riskSectionForLoan } from '@mmgc/collection';
import { Badge } from '@mmgc/ui';
import { can, type Actor } from '@mmgc/platform';
import { BandBadge } from '@/components/risk/band-badge';
import { getDb } from '@/server/db';

export async function RiskSection({ actor, loanId }: { actor: Actor; loanId: string }) {
  if (!can(actor, 'risk.view')) return null;
  const db = getDb();
  const [r, settings, call] = await Promise.all([riskSectionForLoan(db, actor, loanId), riskSettings(db), liveMarginCallOf(db, loanId)]);
  if (!r) return null;
  const t = await getTranslations('risk');
  const tm = await getTranslations('marginCalls');
  const format = await getFormatter();
  return (
    <section aria-label={t('loan.title')} className="space-y-2 rounded-xl border border-line bg-surface p-4">
      <h2 className="flex flex-wrap items-center gap-2 font-semibold">
        {t('loan.title')} <BandBadge band={r.band} labels={settings.bands?.labels ?? null} />
        {r.openTask && <Badge tone="warn">{t('loan.openTask')}</Badge>}
        {call && can(actor, 'marginCall.view') && (
          <Link href={`/collection/margin-calls/${call.id}`} className="inline-flex min-h-11 items-center text-sm font-medium text-accent underline underline-offset-2">
            {tm('detail.loanRisk', { ref: call.ref, status: tm(`status.${call.status}`) })}
          </Link>
        )}
      </h2>
      <dl className="grid gap-2 text-sm sm:grid-cols-4">
        <div><dt className="text-muted">{t('cols.value')}</dt><dd className="tabular-nums">{r.valuePaise === null ? t('unknown') : formatINR(r.valuePaise)}</dd></div>
        <div><dt className="text-muted">{t('cols.owed')}</dt><dd className="tabular-nums">{formatINR(r.owedPaise)}</dd></div>
        <div><dt className="text-muted">{t('cols.ltv')}</dt><dd className="tabular-nums">{r.ltvBps === null ? '—' : formatBps(r.ltvBps)}</dd></div>
        <div><dt className="text-muted">{t('loan.customerLtv')}</dt><dd className="tabular-nums">{r.customerLtvBps === null ? '—' : formatBps(r.customerLtvBps)}</dd></div>
      </dl>
      <p className="text-xs text-muted">{t('loan.revalued', { when: format.relativeTime(r.revaluedAt) })}</p>
    </section>
  );
}
