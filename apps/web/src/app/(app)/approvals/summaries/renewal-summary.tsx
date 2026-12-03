// Owner: 3b track B. The Approvals panel's one-screen summary of LOAN_RENEWAL (PDF §7.1): the loan renewed, the new
// scheme, the gold rate and weight, its value, the eligible amount, what is paid first (provisional rule 1.5), the new
// loan's principal and LTV, and the two renewal settings as recorded. Contract slot: keep the export and props.
import { getTranslations } from 'next-intl/server';
import { and, eq, schemeVersions, schemes } from '@mmgc/db';
import { formatBps, formatGrams, formatINR, renewalRequestDataSchema } from '@mmgc/domain';
import { servicingSummaryFacts } from '@mmgc/lending';
import type { Actor } from '@mmgc/platform';
import { Alert } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { dayText } from '../../loans/top-up/format';

export async function RenewalSummary({ requestId: _requestId, type, data, actor: _actor }: { requestId: string; type: string; data: unknown; actor: Actor }) {
  if (type !== 'LOAN_RENEWAL') return null;
  const t = await getTranslations('renewal.summary');
  const d = renewalRequestDataSchema.safeParse(data);
  if (!d.success) return <Alert tone="danger">{t('unreadable')}</Alert>;
  const db = getDb();
  const f = await servicingSummaryFacts(db, d.data.loanId, d.data.goldRateIds);
  const [s] = await db.select({ code: schemes.code, name: schemes.name }).from(schemeVersions).innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
    .where(and(eq(schemeVersions.schemeId, d.data.schemeId), eq(schemeVersions.version, d.data.schemeVersion)));
  const money = (p: string | bigint) => formatINR(BigInt(p));
  const rows: [string, string][] = [
    [t('loan'), f?.subHead ?? '—'],
    [t('newScheme'), s ? `${s.code} · ${s.name} (v${d.data.schemeVersion})` : `v${d.data.schemeVersion}`],
    ...(d.data.schemeChoiceReason ? [[t('reason'), d.data.schemeChoiceReason] as [string, string]] : []),
    [t('rate'), dayText(d.data.rateDate)],
    [t('gold'), f ? formatGrams(f.netMg) : '—'],
    [t('value'), f?.metalValuePaise != null ? money(f.metalValuePaise) : t('noValue')],
    [t('eligible'), money(d.data.eligiblePaise)],
    [t('interest'), money(d.data.interestToPayPaise)],
    [t('penal'), money(d.data.penalToPayPaise)],
    [t('principal'), money(d.data.principalReductionPaise)],
    [t('payment'), money(d.data.requiredPaymentPaise)],
    [t('carried'), money(d.data.carriedPrincipalPaise)],
    [t('ltvAfter'), d.data.ltvAfterBps === null ? '—' : formatBps(d.data.ltvAfterBps)],
    [t('closing'), t(`closingValues.${d.data.oldLoanClosingRules}`)],
    [t('renewalDay'), t(`dayValues.${d.data.renewalDayInterest}`)],
  ];
  return (
    <section aria-label={t('title')} className="space-y-2" data-testid="renewal-summary">
      <h3 className="font-semibold">{t('title')}</h3>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        {rows.map(([k, v]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="tabular-nums">{v}</dd></div>)}
      </dl>
    </section>
  );
}
