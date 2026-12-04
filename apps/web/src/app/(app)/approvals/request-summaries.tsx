import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { asc, eq, jewels } from '@mmgc/db';
import { formatBps, formatGrams, goldLoanRequestDataSchema } from '@mmgc/domain';
import { goldLoanApprovalSummary, jewelsValuedAboveTest } from '@mmgc/lending';
import type { Actor } from '@mmgc/platform';
import { Alert, Badge, Money } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { EmiLoanSummary } from './summaries/emi-loan-summary';
import { IpmChangeSummary } from './summaries/ipm-change-summary';
import { PledgeSummary } from './summaries/pledge-summary';
import { InvestmentSummary } from './summaries/investment-summary';
import { PayoutRunSummary } from './summaries/payout-run-summary';
import { PartReleaseSummary } from './summaries/part-release-summary';
import { PaymentRequestSummary } from './summaries/payments-summary';
import { PolicyEvidenceSummary } from './summaries/policy-evidence';
import { PurchaseSummary } from './summaries/purchase-summary';
import { TakeoverSummary } from './summaries/takeover-summary';
import { RenewalSummary } from './summaries/renewal-summary';
import { TopUpSummary } from './summaries/topup-summary';
import { WaiverSummary } from './summaries/waiver-summary';

/**
 * One-screen summary of what a request asks for, per request type (the slot on the Approvals panel). Stage 3b adds its
 * servicing types here; a type without a summary shows nothing extra.
 */
export async function RequestTypeSummary({ requestId, type, data, appraisalId, actor }: {
  requestId: string; type: string; data: unknown; appraisalId: string | null; actor: Actor;
}) {
  const props = { requestId, type, data, actor };
  // Stage 3b: each type's summary is its track's slot file (summaries/*); F shows the policy evidence for any type.
  const body = (() => {
    switch (type) {
      case 'GOLD_LOAN': return <GoldLoanSummary data={data} appraisalId={appraisalId} actor={actor} />;
      case 'LOAN_TOPUP': return <TopUpSummary {...props} />;
      case 'LOAN_RENEWAL': return <RenewalSummary {...props} />;
      case 'LOAN_PART_RELEASE': return <PartReleaseSummary {...props} />;
      case 'GOLD_PURCHASE': return <PurchaseSummary {...props} />;
      case 'EMI_LOAN': return <EmiLoanSummary {...props} />;
      // Stage 5 (B): the takeover approval summary.
      case 'TAKEOVER': case 'TAKEOVER_FUNDING': return <TakeoverSummary requestId={requestId} data={data} actor={actor} />;
      case 'PAYMENT_REVERSAL': case 'PAYMENT_BACKDATE': case 'CREDIT_ADJUSTMENT': case 'CREDIT_REFUND': case 'IMPORTED_SCHEME_ASSIGN': case 'OPENING_CORRECTION':
        return <PaymentRequestSummary {...props} />;
      // Stage 6 · F.
      case 'WAIVER': return <WaiverSummary data={data} />;
      case 'IPM_MEMBER_CHANGE': return <IpmChangeSummary data={data} />;
      case 'PLEDGE': case 'PLEDGE_RELEASE': case 'PLEDGE_AMOUNT_CHANGE': case 'PLEDGE_PART_RELEASE': return <PledgeSummary type={type} data={data} />;
      case 'INVESTMENT_IN': return <InvestmentSummary data={data} />;
      case 'INVESTOR_PAYOUT_RUN': return <PayoutRunSummary data={data} />;
      default: return null;
    }
  })();
  return <>{body}<PolicyEvidenceSummary {...props} /></>;
}

/**
 * Final review I3 (PDF §7.1): which scheme (code, name, rate, marked when it is not the recommended one), the gold
 * (net weight, metal value at the rate date) and the LTV at the requested amount next to the scheme's maximum.
 */
async function GoldLoanSummary({ data, appraisalId, actor }: { data: unknown; appraisalId: string | null; actor: Actor }) {
  const t = await getTranslations('workflow.goldLoan');
  const format = await getFormatter();
  const parsed = goldLoanRequestDataSchema.safeParse(data);
  if (!parsed.success) return null;
  const d = parsed.data;
  const f = await goldLoanApprovalSummary(getDb(), actor, appraisalId, d);
  const day = (iso: string) => format.dateTime(new Date(`${iso}T00:00:00Z`), { dateStyle: 'medium', timeZone: 'UTC' });
  const withUs = d.checklist.filter((c) => c.status === 'WITH_US').length;
  // B (integration): jewels valued above their tested purity are highlighted for the check and approval steps.
  const above = appraisalId
    ? jewelsValuedAboveTest(await getDb().select({ lineNo: jewels.lineNo, description: jewels.description, purityPpt: jewels.purityPpt, testedPurityPpt: jewels.testedPurityPpt })
      .from(jewels).where(eq(jewels.appraisalId, appraisalId)).orderBy(asc(jewels.lineNo)))
    : [];
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="text-right text-sm font-medium tabular-nums text-ink">{value}</dd>
    </div>
  );
  return (
    <div className="space-y-2">
    {d.copilot && d.copilot.findings.length > 0 && (
      <Alert tone="warn">
        <p className="font-medium">{t('copilot')}</p>
        <ul className="mt-1 list-disc pl-5">{d.copilot.findings.map((f) => <li key={f.code}>{f.text}</li>)}</ul>
        {d.copilot.reason && <p className="mt-1">{t('copilotReason', { reason: d.copilot.reason })}</p>}
      </Alert>
    )}
    {d.documentMismatches && <Alert tone="warn">{t('documentMismatches', { codes: d.documentMismatches.join(', ') })}</Alert>}
    {d.riskFlagsWarned && (
      <Alert tone="warn">{t('flaggedWarned', { flags: d.riskFlagsWarned.map((f) => t(`flags.${f}`)).join(', ') })}</Alert>
    )}
    {above.length > 0 && (
      <Alert tone="warn">
        {t('valuedAboveTest', { lines: above.map((j) => t('valuedAboveTestLine', { line: j.lineNo, description: j.description, valued: j.purityPpt, tested: j.testedPurityPpt })).join('; ') })}
      </Alert>
    )}
    <dl className="divide-y divide-line">
      {row(t('amount'), <Money paise={d.amountPaise} />)}
      {row(t('eligible'), <Money paise={d.eligiblePaise} />)}
      {row(t('scheme'), (
        <span className="inline-flex flex-wrap items-center justify-end gap-2">
          {f.scheme ? t('schemeValue', { code: f.scheme.code, name: f.scheme.name, version: f.scheme.version }) : t('schemeNotOffered', { version: d.schemeVersion })}
          {f.recommended === 'NO' && <Badge tone="warn">{t('notRecommended')}</Badge>}
        </span>
      ))}
      {f.scheme && row(t('rate'), t(f.scheme.interestBasis === 'MONTHLY_RATE' ? 'ratePerMonth' : 'ratePerYear', { rate: formatBps(f.scheme.rateBps) }))}
      {d.schemeChoiceReason && row(t('schemeReason'), <span className="font-normal">{d.schemeChoiceReason}</span>)}
      {f.netMg !== null && row(t('netWeight'), formatGrams(f.netMg))}
      {f.metalValuePaise !== null && row(t('metalValue'), (
        <span><Money paise={f.metalValuePaise} />{f.rateDate && <span className="block text-xs font-normal text-muted">{t('metalValueAt', { date: day(f.rateDate) })}</span>}</span>
      ))}
      {f.ltvBps !== null && row(t('ltv'), f.scheme?.maxLtvBps != null
        ? t('ltvValue', { ltv: formatBps(f.ltvBps), max: formatBps(f.scheme.maxLtvBps) })
        : t('ltvNoMax', { ltv: formatBps(f.ltvBps) }))}
      {row(t('checklist'), d.checklist.length ? t('checklistValue', { withUs, total: d.checklist.length }) : t('none'))}
      {appraisalId && row(t('appraisal'), (
        <Link href={`/appraisals/${appraisalId}`} className="inline-flex min-h-11 items-center text-accent underline-offset-2 hover:underline">
          {t('openAppraisal')}
        </Link>
      ))}
    </dl>
    </div>
  );
}
