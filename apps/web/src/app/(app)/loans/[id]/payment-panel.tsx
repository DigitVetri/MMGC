// Owner: 3b track A. "Take payment" panel (quote, split + explain, mode / UTR / proof, excess choice, receipt).
// Contract slot (mounted by the loan page — the page file is the controller's): replace the body, keep the export and props.
import { getTranslations } from 'next-intl/server';
import type { Actor } from '@mmgc/platform';
import type { LoanPageData } from '@mmgc/lending';

export async function PaymentPanel({ actor: _actor, page }: { actor: Actor; page: LoanPageData }) {
  if (page.loan.status === 'CLOSED') return null;
  const t = await getTranslations('payments');
  return (
    <section aria-label={t('panel.title')} className="rounded-xl border border-line bg-surface p-4">
      <h2 className="font-semibold">{t('panel.title')}</h2>
      <p className="text-sm text-muted">{t('panel.placeholder')}</p>
    </section>
  );
}
