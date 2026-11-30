import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { asc, eq, jewels } from '@mmgc/db';
import { goldLoanRequestDataSchema } from '@mmgc/domain';
import { jewelsValuedAboveTest } from '@mmgc/lending';
import { Alert, Money } from '@mmgc/ui';
import { getDb } from '@/server/db';

/**
 * One-screen summary of what a request asks for, per request type (the slot on the Approvals panel). Stage 3b adds its
 * servicing types here; a type without a summary shows nothing extra.
 */
export async function RequestTypeSummary({ type, data, appraisalId }: { type: string; data: unknown; appraisalId: string | null }) {
  if (type === 'GOLD_LOAN') return <GoldLoanSummary data={data} appraisalId={appraisalId} />;
  return null;
}

async function GoldLoanSummary({ data, appraisalId }: { data: unknown; appraisalId: string | null }) {
  const t = await getTranslations('workflow.goldLoan');
  const parsed = goldLoanRequestDataSchema.safeParse(data);
  if (!parsed.success) return null;
  const d = parsed.data;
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
      {row(t('scheme'), t('schemeValue', { version: d.schemeVersion }))}
      {d.schemeChoiceReason && row(t('schemeReason'), <span className="font-normal">{d.schemeChoiceReason}</span>)}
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
