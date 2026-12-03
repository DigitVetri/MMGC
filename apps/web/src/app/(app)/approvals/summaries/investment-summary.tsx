// Stage 7 · D: the Approvals panel's summary of an INVESTMENT_IN — the amount, the rate against the card, and why an MD is asked.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { investmentInRequestDataSchema } from '@mmgc/domain';
import { Money } from '@mmgc/ui';

const row = (label: string, value: React.ReactNode) => <div className="contents"><dt className="text-muted">{label}</dt><dd>{value}</dd></div>;

export async function InvestmentSummary({ data }: { data: unknown }) {
  const t = await getTranslations('investors.summary');
  const d = investmentInRequestDataSchema.safeParse(data);
  if (!d.success) return null;
  const x = d.data;
  return (
    <section aria-label={t('title')} className="space-y-2 rounded-lg border border-line p-3 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {row(t('investment'), <Link className="text-accent underline-offset-2 hover:underline" href={`/investments/${x.investmentId}`}>{t('open')}</Link>)}
        {row(t('amount'), <Money paise={x.amountPaise} />)}
        {row(t('rate'), x.cardRateBps === null ? t('rateNegotiated', { pct: (x.rateBpsPerYear / 100).toFixed(2) }) : t('rateVsCard', { pct: (x.rateBpsPerYear / 100).toFixed(2), card: (x.cardRateBps / 100).toFixed(2) }))}
        {row(t('why'), x.reasons.map((r) => t(`reason_${r}`)).join(' · '))}
      </dl>
    </section>
  );
}
