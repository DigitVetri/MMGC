// Stage 7 · D2: the Approvals panel's summary of an INVESTOR_PAYOUT_RUN — what the run pays, the TDS, and why an MD is asked.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { investorPayoutRunRequestDataSchema } from '@mmgc/domain';
import { Money } from '@mmgc/ui';

const row = (label: string, value: React.ReactNode) => <div className="contents"><dt className="text-muted">{label}</dt><dd>{value}</dd></div>;

export async function PayoutRunSummary({ data }: { data: unknown }) {
  const t = await getTranslations('investors.summary');
  const tr = await getTranslations('investors.payoutRuns');
  const d = investorPayoutRunRequestDataSchema.safeParse(data);
  if (!d.success) return null;
  const x = d.data;
  return (
    <section aria-label={t('run')} className="space-y-2 rounded-lg border border-line p-3 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {row(t('run'), <Link className="text-accent underline-offset-2 hover:underline" href={`/investments/payout-runs/${x.runId}`}>{x.ref} · {t('openRun')}</Link>)}
        {row(t('runCounts'), tr('countsShort', { toPay: x.toPay, held: x.held }))}
        {row(tr('interest'), <Money paise={x.interestPaise} />)}
        {row(tr('principal'), <Money paise={x.principalPaise} />)}
        {row(t('runTds'), <Money paise={x.tdsPaise} />)}
        {row(t('runNet'), <Money paise={x.netPaise} />)}
        {row(t('runWhy'), x.reason === 'EVERY_RUN' ? t('why_EVERY_RUN') : t('why_ABOVE', { n: x.aboveCount }))}
      </dl>
    </section>
  );
}
