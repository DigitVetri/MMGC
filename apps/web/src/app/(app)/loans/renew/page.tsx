// Owner: 3b track B. Where a renewal starts — ?request=<id> resumes a returned LOAN_RENEWAL on its loan's renewal page.
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { isUuid } from '@mmgc/domain';
import { servicingRequestForEdit } from '@mmgc/lending';
import { DomainError } from '@mmgc/platform';
import { Alert, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export default async function Page({ searchParams }: { searchParams: Promise<{ request?: string }> }) {
  const user = await requireUser({ permission: 'renewal.request' });
  const t = await getTranslations('renewal');
  const sp = await searchParams;
  let missing: string | null = null;
  if (sp.request && isUuid(sp.request)) {
    let loanId: string | null = null;
    try {
      loanId = (await servicingRequestForEdit(getDb(), user.actor, sp.request, 'LOAN_RENEWAL')).loanId;
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      missing = e.message;
    }
    if (loanId) redirect(`/loans/${loanId}/renew?request=${sp.request}`);
  }
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {missing && <Alert tone="danger">{missing}</Alert>}
      <p className="text-sm">{t('startText')}</p>
      <div className="flex flex-wrap gap-3">
        <Link href="/loans/renewals-due" className={buttonClass()}>{t('openDue')}</Link>
        <Link href="/loans" className={buttonClass('secondary')}>{t('openLoans')}</Link>
      </div>
    </div>
  );
}
