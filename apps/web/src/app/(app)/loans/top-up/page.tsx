// Owner: 3b track B. Where a top-up starts — ?request=<id> resumes a returned LOAN_TOPUP on its loan's top-up page.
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
  const user = await requireUser({ permission: 'topup.request' });
  const t = await getTranslations('topUp');
  const sp = await searchParams;
  let missing: string | null = null;
  if (sp.request && isUuid(sp.request)) {
    let loanId: string | null = null;
    try {
      loanId = (await servicingRequestForEdit(getDb(), user.actor, sp.request, 'LOAN_TOPUP')).loanId;
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      missing = e.message;
    }
    if (loanId) redirect(`/loans/${loanId}/top-up?request=${sp.request}`);
  }
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {missing && <Alert tone="danger">{missing}</Alert>}
      <p className="text-sm">{t('startText')}</p>
      <div className="flex flex-wrap gap-3">
        <Link href="/loans/top-up-eligible" className={buttonClass()}>{t('openEligible')}</Link>
        <Link href="/loans" className={buttonClass('secondary')}>{t('openLoans')}</Link>
      </div>
    </div>
  );
}
