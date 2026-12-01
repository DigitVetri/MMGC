// Owner: 3b track E. The vehicle record of a bike / car loan (status changes, RC / insurance).
// Contract slot (mounted by the loan page — the page file is the controller's): replace the body, keep the export and props.
import { getTranslations } from 'next-intl/server';
import type { Actor } from '@mmgc/platform';
import type { LoanPageData } from '@mmgc/lending';

export async function VehicleSection({ actor: _actor, page }: { actor: Actor; page: LoanPageData }) {
  if (page.loan.type !== 'BIKE' && page.loan.type !== 'CAR') return null;
  const t = await getTranslations('vehicles');
  return (
    <section aria-label={t('section.title')} className="rounded-xl border border-line bg-surface p-4">
      <h2 className="font-semibold">{t('section.title')}</h2>
      <p className="text-sm text-muted">{t('section.placeholder')}</p>
    </section>
  );
}
