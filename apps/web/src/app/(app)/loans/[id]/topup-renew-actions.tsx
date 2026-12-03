// Owner: 3b track B. Top-up / renewal entry points for this loan (contract slot, mounted by the loan page — the page file
// is the controller's): replace the body, keep the export and props. Track C owns release-close-actions.tsx.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { can, type Actor } from '@mmgc/platform';
import type { LoanPageData } from '@mmgc/lending';
import { buttonClass } from '@mmgc/ui';

export async function TopUpRenewActions({ actor, page }: { actor: Actor; page: LoanPageData }) {
  const l = page.loan;
  if (l.status !== 'OPEN' || l.type !== 'GOLD' || !l.goldLot || !l.scheme) return null;
  const topUp = can(actor, 'topup.request', { branchId: l.branchId });
  const renew = can(actor, 'renewal.request', { branchId: l.branchId });
  if (!topUp && !renew) return null;
  const t = await getTranslations('topUp');
  return (
    <section aria-label={t('actions.title')} className="space-y-3 rounded-xl border border-line bg-surface p-4" data-testid="topup-renew-actions">
      <h2 className="font-semibold">{t('actions.title')}</h2>
      <p className="text-sm text-muted">{t('actions.text')}</p>
      <div className="flex flex-wrap gap-3">
        {topUp && <Link href={`/loans/${l.id}/top-up`} className={buttonClass('secondary')}>{t('actions.topUp')}</Link>}
        {renew && <Link href={`/loans/${l.id}/renew`} className={buttonClass('secondary')}>{t('actions.renew')}</Link>}
      </div>
    </section>
  );
}
