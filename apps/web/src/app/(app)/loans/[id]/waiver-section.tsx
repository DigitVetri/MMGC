// Stage 6 · F (loan page): ask for a waiver of interest / penal on a gold loan. The approved waiver is used at the
// counter with the payment (the payment panel lists it). Refused in plain words until an MD sets the waiver limits.
import { getTranslations } from 'next-intl/server';
import { WAIVER_REASONS } from '@mmgc/domain';
import type { LoanPageData } from '@mmgc/lending';
import { can, getSetting, type Actor } from '@mmgc/platform';
import { Alert } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { WaiverForm } from './waiver-form';

export async function WaiverSection({ actor, page }: { actor: Actor; page: LoanPageData }) {
  const loan = page.loan;
  if (loan.status === 'CLOSED' || loan.type !== 'GOLD' || !can(actor, 'waivers.request', { branchId: loan.branchId })) return null;
  const t = await getTranslations('waivers');
  const limits = await getSetting(getDb(), 'waivers.limits');
  return (
    <section aria-label={t('title')} className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <details>
        <summary className="min-h-11 cursor-pointer py-2 font-semibold">{t('title')}</summary>
        <div className="space-y-3 pt-2">
          <p className="text-sm text-muted">{t('intro')}</p>
          {limits ? <WaiverForm loanId={loan.id} reasons={WAIVER_REASONS} items={limits.items} /> : <Alert tone="warn">{t('limitsUnset')}</Alert>}
        </div>
      </details>
    </section>
  );
}
