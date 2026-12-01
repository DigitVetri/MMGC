// Owner: 3b track B + C (each adds its own links in its own marked block). Top-up / renewal (B) and part release / close / hand-back (C) entry points for this loan.
// Contract slot (mounted by the loan page — the page file is the controller's): replace the body, keep the export and props.
import { getTranslations } from 'next-intl/server';
import type { Actor } from '@mmgc/platform';
import type { LoanPageData } from '@mmgc/lending';

export async function ServicingActions({ actor: _actor, page }: { actor: Actor; page: LoanPageData }) {
  if (page.loan.status === 'CLOSED') return null;
  const t = await getTranslations('closing');
  return (
    <section aria-label={t('actions.title')} className="rounded-xl border border-line bg-surface p-4">
      <h2 className="font-semibold">{t('actions.title')}</h2>
      <p className="text-sm text-muted">{t('actions.placeholder')}</p>
    </section>
  );
}
