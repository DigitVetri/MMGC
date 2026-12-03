// Stage 7 · A: the Approvals panel's summary of an IPM_MEMBER_CHANGE — add or change, the limits and fee asked, why.
import { getTranslations } from 'next-intl/server';
import { ipmMemberChangeDataSchema } from '@mmgc/domain';
import { Money } from '@mmgc/ui';

export async function IpmChangeSummary({ data }: { data: unknown }) {
  const d = ipmMemberChangeDataSchema.safeParse(data);
  if (!d.success) return null;
  const t = await getTranslations('funding.member');
  const c = d.data;
  const f = c.fee;
  const fee = f.type === 'NONE' ? t('fee.NONE') : f.type === 'MONTHLY_FIXED' ? <><Money paise={f.amountPaise} /> {t('fee.MONTHLY_FIXED')}</> : `${f.rateBps / 100} % · ${t(`fee.${f.type}`)}`;
  const row = (label: string, value: React.ReactNode) => <div className="contents"><dt className="text-muted">{label}</dt><dd>{value}</dd></div>;
  return (
    <section aria-label={t('limits')} className="space-y-2 rounded-lg border border-line p-3 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {row(t('requestKind'), t(`kind.${c.kind}`))}
        {row(t('outstandingCap'), <Money paise={c.limits.outstandingCapPaise} />)}
        {row(t('perInstitutionCap'), <Money paise={c.limits.perInstitutionCapPaise} />)}
        {row(t('feeLabel'), fee)}
        {f.type !== 'NONE' && f.tds && row('TDS', `${f.tds.section} · ${f.tds.rateBps / 100} %`)}
        {row(t('reason'), c.reason)}
      </dl>
    </section>
  );
}
