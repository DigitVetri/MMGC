// Owner: 3b track C. Part release — find the loan; ?request=<id> resumes a returned LOAN_PART_RELEASE (its loan's screen).
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { partReleaseRequestLoan } from '@mmgc/lending';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { FindLoan } from '../close/find-loan';

export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string; request?: string }> }) {
  const user = await requireUser({ permission: 'partRelease.request' });
  const { q, request } = await searchParams;
  if (request) {
    // Final review P-M9: scoped to the person's branch (no loan id leaks through the redirect).
    const loanId = await partReleaseRequestLoan(getDb(), user.actor, request);
    if (loanId) redirect(`/loans/${loanId}/part-release`);
  }
  const t = await getTranslations('partRelease');
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('find.intro')} />
      <FindLoan actor={user.actor} q={q ?? ''} action="/loans/part-release" linkLabel="partRelease" path={(id) => `/loans/${id}/part-release`} />
    </div>
  );
}
