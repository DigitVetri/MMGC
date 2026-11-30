'use client';
// Owner: 3a track A (shared since the integration: the scheme preview and the loan page's "Explain this amount"). "Explain every number": an accrue() result as totals plus one card per breakdown line with its formula.
// Reusable by the loan page (track F): pass the Accrual from accrue(). Lines are [from, to) internally; the period is shown
// as "from … up to <last charged day>".
import { useFormatter, useTranslations } from 'next-intl';
import { addDays, type Accrual } from '@mmgc/domain';
import { Money } from '@mmgc/ui';

export function AccrualBreakdown({ accrual, title }: { accrual: Accrual; title?: string }) {
  const t = useTranslations('interest');
  const format = useFormatter();
  const day = (iso: string) => format.dateTime(new Date(`${iso}T00:00:00Z`), { dateStyle: 'medium', timeZone: 'UTC' });
  const totals: [string, bigint][] = [
    [t('principal'), accrual.principalPaise],
    [t('interest'), accrual.interestPaise],
    [t('penal'), accrual.penalPaise],
    ...(accrual.roundingAdjustmentPaise !== 0n ? [[t('rounding'), accrual.roundingAdjustmentPaise] as [string, bigint]] : []),
  ];
  return (
    <section className="space-y-3" aria-label={title ?? t('breakdownTitle')}>
      <h4 className="text-sm font-semibold text-ink">{title ?? t('breakdownTitle')}</h4>
      <p className="text-xs text-muted">{t('sampleAsOf', { date: day(accrual.asOf) })}</p>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        {totals.map(([label, v]) => (
          <div key={label}>
            <dt className="text-xs text-muted">{label}</dt>
            <dd><Money paise={v} display="always" /></dd>
          </div>
        ))}
        <div className="col-span-2 sm:col-span-4">
          <dt className="text-xs text-muted">{t('total')}</dt>
          <dd className="text-base font-semibold"><Money paise={accrual.totalPaise} display="always" /></dd>
        </div>
      </dl>
      {accrual.breakdown.length === 0 ? (
        <p className="text-sm text-muted">{t('noLines')}</p>
      ) : (
        <ol className="space-y-2">
          {accrual.breakdown.map((l, i) => (
            <li key={`${l.kind}-${l.from}-${i}`} className="rounded-lg border border-line bg-surface p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-medium">{t(`kinds.${l.kind}`)}</span>
                <Money paise={l.amountPaise} display="always" className="text-sm font-medium" />
              </div>
              {l.kind !== 'ROUNDING' && l.days > 0 && (
                <p className="text-xs text-muted">{t('period', { from: day(l.from), last: day(addDays(l.to, -1)), days: l.days })}</p>
              )}
              <p className="mt-1 break-words text-xs text-ink">{l.formula}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
