// Owner: 3b track C. Part release / close / hand-back entry points for this loan (contract slot, mounted by the loan page —
// the page file is the controller's): keep the export and props. Track B owns topup-renew-actions.tsx.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { eq, goldLots } from '@mmgc/db';
import { can, type Actor } from '@mmgc/platform';
import type { LoanPageData } from '@mmgc/lending';
import { Alert, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';

export async function ReleaseCloseActions({ actor, page }: { actor: Actor; page: LoanPageData }) {
  const loan = page.loan;
  if (loan.type !== 'GOLD' || !loan.goldLot) return null;
  const t = await getTranslations('closing');
  const [lot] = await getDb().select({ status: goldLots.status, frozen: goldLots.frozen, lotNo: goldLots.lotNo }).from(goldLots).where(eq(goldLots.id, loan.goldLot.id));
  const open = loan.status === 'OPEN';
  const branch = { branchId: loan.branchId };
  const links = [
    open && can(actor, 'partRelease.request', branch) && { href: `/loans/${loan.id}/part-release`, label: t('actions.partRelease'), variant: 'secondary' as const },
    open && can(actor, 'closing.request', branch) && { href: `/loans/${loan.id}/close`, label: t('actions.close'), variant: 'secondary' as const },
    lot?.status !== 'RELEASED' && can(actor, 'custody.handover.give', branch) && { href: `/loans/${loan.id}/hand-back`, label: t('actions.handBack'), variant: open ? 'ghost' as const : 'primary' as const },
  ].filter((x): x is { href: string; label: string; variant: 'primary' | 'secondary' | 'ghost' } => !!x);
  if (links.length === 0 && open) return null;
  return (
    <section aria-labelledby="release-close-h" className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <h2 id="release-close-h" className="font-semibold">{t('actions.title')}</h2>
      {!open && lot?.status !== 'RELEASED' && <p className="text-sm text-muted">{t('actions.closedNote')}</p>}
      {lot?.frozen && <Alert tone="warn">{t('actions.lotFrozen', { lotNo: lot.lotNo })}</Alert>}
      {lot?.status === 'PLEDGED_OUT' && <Alert tone="warn">{t('actions.lotPledged')}</Alert>}
      {links.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {links.map((l) => <Link key={l.href} href={l.href} className={buttonClass(l.variant)}>{l.label}</Link>)}
        </div>
      )}
    </section>
  );
}
