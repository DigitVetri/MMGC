// Stage 6 · F: the Approvals panel's summary of a WAIVER request — what is waived, what was due when asked, why.
import { getTranslations } from 'next-intl/server';
import { waiverRequestDataSchema } from '@mmgc/domain';
import { getSetting } from '@mmgc/platform';
import { Money } from '@mmgc/ui';
import { getDb } from '@/server/db';

export async function WaiverSummary({ data }: { data: unknown }) {
  const d = waiverRequestDataSchema.safeParse(data);
  if (!d.success) return null;
  const t = await getTranslations('waivers');
  const days = await getSetting(getDb(), 'waivers.validityDays');
  const w = d.data;
  const row = (label: string, value: React.ReactNode) => <div className="contents"><dt className="text-muted">{label}</dt><dd>{value}</dd></div>;
  return (
    <section aria-label={t('report.title')} className="space-y-2 rounded-lg border border-line p-3 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {BigInt(w.interestPaise) > 0n && row(t('summary.interest'), <Money paise={w.interestPaise} />)}
        {BigInt(w.penalPaise) > 0n && row(t('summary.penal'), <Money paise={w.penalPaise} />)}
        {row(t('summary.dueWhenAsked'), <span><Money paise={w.dueInterestPaise} /> + <Money paise={w.duePenalPaise} /></span>)}
        {row(t('summary.reason'), t(`reasons.${w.reason}`))}
        {w.note && row(t('summary.note'), w.note)}
      </dl>
      <p className="text-muted">{t('summary.effect', { days })}</p>
    </section>
  );
}
