// Owner: 3b track D. The figures of a purchase, line by line (PDF §7.5: value at the approved rate, each deduction, the
// loan netted, the net) with the engine's / service's "explain" lines. Server component; money shown with <Money>.
import { getTranslations } from 'next-intl/server';
import { formatBps, formatGrams } from '@mmgc/domain';
import { dayLabel, type PurchaseQuote } from '@mmgc/lending';
import { Money } from '@mmgc/ui';

export async function QuoteFigures({ quote }: { quote: PurchaseQuote }) {
  const t = await getTranslations('purchase');
  const row = (label: string, value: React.ReactNode, strong = false) => (
    <div className={`flex flex-wrap items-baseline justify-between gap-2 py-1.5 ${strong ? 'border-t border-line pt-2 font-semibold text-ink' : ''}`}>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
  return (
    <div className="space-y-3">
      <dl className="divide-y divide-line/50">
        {row(t('quote.netWeight'), formatGrams(quote.netMg))}
        {row(`${t('quote.gold')} (${t('quote.rateOf', { date: dayLabel(quote.rateDate) })})`, <Money paise={quote.goldValuePaise.toString()} display="always" />)}
        {quote.deductions.map((d) => row(
          `− ${t(`deduction.${d.code}`)} (${d.kind === 'FIXED' ? t('deduction.fixed') : t('deduction.percent', { value: formatBps(d.bps ?? 0) })})`,
          <Money paise={d.amountPaise} display="always" />,
        ))}
        {row(`− ${t('quote.deductionsTotal')}`, <Money paise={quote.deductionsPaise.toString()} display="always" />)}
        {quote.loanSettlementPaise > 0n && row(`− ${t('quote.loan')}`, <Money paise={quote.loanSettlementPaise.toString()} display="always" />)}
        {quote.shortfallPaise > 0n
          ? row(t('quote.shortfall'), <Money paise={quote.shortfallPaise.toString()} display="always" />, true)
          : row(t('quote.net'), <Money paise={quote.netPayablePaise.toString()} display="always" />, true)}
      </dl>
      <details className="text-sm">
        <summary className="inline-flex min-h-11 cursor-pointer items-center text-accent sm:min-h-0">{t('quote.explain')}</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">
          {quote.explain.map((line, i) => <li key={i}>{line}</li>)}
        </ul>
      </details>
    </div>
  );
}
