// Stage 7 · B: the Approvals panel's summary of a PLEDGE (what goes out, to whom, at what rate) and a PLEDGE_RELEASE
// (what MMGC pays back, and why), with a link to the pledge.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { pledgeAmountChangeDataSchema, pledgePartReleaseDataSchema, pledgeReleaseDataSchema, pledgeRequestDataSchema } from '@mmgc/domain';
import { Money } from '@mmgc/ui';

const row = (label: string, value: React.ReactNode) => <div className="contents"><dt className="text-muted">{label}</dt><dd>{value}</dd></div>;
const box = 'space-y-2 rounded-lg border border-line p-3 text-sm';

export async function PledgeSummary({ type, data }: { type: string; data: unknown }) {
  const t = await getTranslations('funding.pledgeSummary');
  if (type === 'PLEDGE') {
    const d = pledgeRequestDataSchema.safeParse(data);
    if (!d.success) return null;
    const p = d.data;
    return (
      <section aria-label={t('title')} className={box}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          {row(t('pledge'), <Link className="text-accent underline-offset-2 hover:underline" href={`/funding/pledges/${p.pledgeId}`}>{p.ref}</Link>)}
          {row(t('member'), p.memberRef)}
          {row(t('institution'), p.institutionName)}
          {row(t('amount'), <Money paise={p.amountPaise} />)}
          {row(t('rate'), t('rateValue', { pct: (p.rateBpsPerYear / 100).toFixed(2), source: t(`source_${p.rateSource}`), days: p.tenureDays }))}
          {p.rateReason && row(t('rateReason'), p.rateReason)}
          {row(t('lots'), t('lotsValue', { n: p.lotNos.length, lots: p.lotNos.join(', '), customers: p.customers, stock: p.ownStockLots }))}
        </dl>
      </section>
    );
  }
  const link = (id: string, ref: string) => <Link className="text-accent underline-offset-2 hover:underline" href={`/funding/pledges/${id}`}>{ref}</Link>;
  if (type === 'PLEDGE_AMOUNT_CHANGE') {
    const c = pledgeAmountChangeDataSchema.safeParse(data);
    if (!c.success) return null;
    return (
      <section aria-label={t('changeTitle')} className={box}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          {row(t('pledge'), link(c.data.pledgeId, c.data.ref))}
          {row(t('borrowedNow'), <Money paise={c.data.oldPrincipalPaise} />)}
          {row(t('newAmount'), <Money paise={c.data.newPrincipalPaise} />)}
          {row(t('reason'), c.data.reason)}
        </dl>
      </section>
    );
  }
  if (type === 'PLEDGE_PART_RELEASE') {
    const c = pledgePartReleaseDataSchema.safeParse(data);
    if (!c.success) return null;
    return (
      <section aria-label={t('partTitle')} className={box}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          {row(t('pledge'), link(c.data.pledgeId, c.data.ref))}
          {row(t('repaid'), <Money paise={c.data.principalPaise} />)}
          {row(t('newAmount'), <Money paise={c.data.newPrincipalPaise} />)}
          {row(t('lots'), c.data.lotNos.join(', '))}
          {row(t('reason'), c.data.reason)}
        </dl>
      </section>
    );
  }
  const d = pledgeReleaseDataSchema.safeParse(data);
  if (!d.success) return null;
  const r = d.data;
  return (
    <section aria-label={t('releaseTitle')} className={box}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {row(t('pledge'), <Link className="text-accent underline-offset-2 hover:underline" href={`/funding/pledges/${r.pledgeId}`}>{r.ref}</Link>)}
        {row(t('principal'), <Money paise={r.principalPaise} />)}
        {row(t('interest'), <Money paise={r.interestPaise} />)}
        {row(t('reason'), r.reason)}
      </dl>
    </section>
  );
}
