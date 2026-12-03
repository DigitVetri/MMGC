// Owner: 3b track C. The Approvals panel's one-screen summary of LOAN_PART_RELEASE (PDF §7.1): the jewels to release and
// to keep (weights), the payment needed as quoted, the principal left, what the scheme allows on the jewels kept, the
// LTV after and the gold-rate date — and the rule it follows (provisional answer 1.4).
import { getTranslations } from 'next-intl/server';
import { asc, inArray, jewels } from '@mmgc/db';
import { formatBps, formatGrams, partReleaseRequestDataSchema } from '@mmgc/domain';
import { dayLabel } from '@mmgc/lending';
import type { Actor } from '@mmgc/platform';
import { Money } from '@mmgc/ui';
import { getDb } from '@/server/db';

export async function PartReleaseSummary({ requestId: _requestId, type, data, actor: _actor }: { requestId: string; type: string; data: unknown; actor: Actor }) {
  if (type !== 'LOAN_PART_RELEASE') return null;
  const parsed = partReleaseRequestDataSchema.safeParse(data);
  if (!parsed.success) return null;
  const d = parsed.data;
  const t = await getTranslations('partRelease.summary');
  const rows = await getDb().select({ id: jewels.id, lineNo: jewels.lineNo, description: jewels.description, netMg: jewels.netMg, grossMg: jewels.grossMg })
    .from(jewels).where(inArray(jewels.id, [...d.jewelIds, ...d.keptJewelIds])).orderBy(asc(jewels.lineNo));
  const list = (ids: string[]) => (
    <ul className="list-disc pl-5 tabular-nums">
      {rows.filter((j) => ids.includes(j.id)).map((j) => <li key={j.id}>{j.lineNo}. {j.description} — {formatGrams(j.netMg)} net</li>)}
    </ul>
  );
  const row = (label: string, value: React.ReactNode) => (
    <div className="grid gap-1 sm:grid-cols-[14rem_1fr]"><dt className="text-muted">{label}</dt><dd>{value}</dd></div>
  );
  return (
    <dl className="space-y-2 text-sm" data-testid="part-release-summary">
      {row(t('release'), list(d.jewelIds))}
      {row(t('kept'), list(d.keptJewelIds))}
      {row(t('required', { date: dayLabel(d.asOf) }), <span className="font-semibold"><Money paise={d.requiredPaymentPaise} display="always" /></span>)}
      {row(t('principalAfter'), <Money paise={d.principalAfterPaise} display="always" />)}
      {row(t('keptEligible'), <Money paise={d.keptEligiblePaise} display="always" />)}
      {row(t('ltvAfter'), d.ltvAfterBps === null ? '—' : formatBps(d.ltvAfterBps))}
      {row(t('rateDate'), dayLabel(d.rateDate))}
      <p className="text-xs text-muted">{t('rule')}</p>
    </dl>
  );
}
