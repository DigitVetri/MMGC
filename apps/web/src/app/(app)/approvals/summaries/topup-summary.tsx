// Owner: 3b track B. The Approvals panel's one-screen summary of LOAN_TOPUP (PDF §7.1): the loan and its scheme, the gold
// rate and weight, its value, the eligible amount, the top-up, the interest and penal taken from it, what the customer
// receives, the new principal and the LTV after (as 3a I3). Contract slot: keep the export and props.
import { getTranslations } from 'next-intl/server';
import { formatBps, formatGrams, formatINR, topUpRequestDataSchema } from '@mmgc/domain';
import { servicingSummaryFacts } from '@mmgc/lending';
import type { Actor } from '@mmgc/platform';
import { Alert } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { dayText } from '../../loans/top-up/format';

export async function TopUpSummary({ requestId: _requestId, type, data, actor: _actor }: { requestId: string; type: string; data: unknown; actor: Actor }) {
  if (type !== 'LOAN_TOPUP') return null;
  const t = await getTranslations('topUp.summary');
  const tf = await getTranslations('topUp.figures');
  const d = topUpRequestDataSchema.safeParse(data);
  if (!d.success) return <Alert tone="danger">{t('unreadable')}</Alert>;
  const f = await servicingSummaryFacts(getDb(), d.data.loanId, d.data.goldRateIds);
  const money = (p: string | bigint) => formatINR(BigInt(p));
  const rows: [string, string][] = [
    [t('loan'), f?.subHead ?? '—'],
    [t('scheme'), f?.scheme ? `${f.scheme.code} · ${f.scheme.name} (v${f.scheme.version})` : '—'],
    [t('rate'), dayText(d.data.rateDate)],
    [t('gold'), f ? formatGrams(f.netMg) : '—'],
    [t('value'), f?.metalValuePaise != null ? money(f.metalValuePaise) : t('noValue')],
    [t('eligible'), money(d.data.eligibleTotalPaise)],
    [t('topUp'), money(d.data.amountPaise)],
    [t('deducted'), money(BigInt(d.data.settleInterestPaise) + BigInt(d.data.settlePenalPaise))],
    [t('net'), money(d.data.netPayoutPaise)],
    [t('newPrincipal'), money(d.data.newPrincipalPaise)],
    [t('ltvAfter'), formatBps(d.data.ltvAfterBps)],
    [t('rules'), `${tf(`tenure.${d.data.rules.tenure}`)} ${tf(`minimumDays.${d.data.rules.minimumDaysOnTopUp}`)}`],
  ];
  return (
    <section aria-label={t('title')} className="space-y-2" data-testid="topup-summary">
      <h3 className="font-semibold">{t('title')}</h3>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        {rows.map(([k, v]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="tabular-nums">{v}</dd></div>)}
      </dl>
    </section>
  );
}
