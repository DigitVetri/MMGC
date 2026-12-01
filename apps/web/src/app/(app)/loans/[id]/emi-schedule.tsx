// Owner: 3b track E. EMI schedule and foreclosure quote of a non-gold loan.
// Contract slot (mounted by the loan page — the page file is the controller's): replace the body, keep the export and props.
import { getTranslations } from 'next-intl/server';
import type { Actor } from '@mmgc/platform';
import type { LoanPageData } from '@mmgc/lending';

export async function EmiScheduleSection({ actor: _actor, page }: { actor: Actor; page: LoanPageData }) {
  if (page.loan.type === 'GOLD') return null;
  const t = await getTranslations('emi');
  return (
    <section aria-label={t('schedule.title')} className="rounded-xl border border-line bg-surface p-4">
      <h2 className="font-semibold">{t('schedule.title')}</h2>
      <p className="text-sm text-muted">{t('schedule.placeholder')}</p>
    </section>
  );
}
