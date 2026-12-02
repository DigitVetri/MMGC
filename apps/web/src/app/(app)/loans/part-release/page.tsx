// Owner: 3b track C. Part release — find the loan; ?request=<id> resumes a returned LOAN_PART_RELEASE (its loan's screen).
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { and, eq, requests } from '@mmgc/db';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { FindLoan } from '../close/find-loan';

export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string; request?: string }> }) {
  const user = await requireUser({ permission: 'partRelease.request' });
  const { q, request } = await searchParams;
  if (request && /^[0-9a-f-]{36}$/i.test(request)) {
    const [r] = await getDb().select({ loanId: requests.loanId }).from(requests)
      .where(and(eq(requests.id, request), eq(requests.type, 'LOAN_PART_RELEASE')));
    if (r?.loanId) redirect(`/loans/${r.loanId}/part-release`);
  }
  const t = await getTranslations('partRelease');
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('find.intro')} />
      <FindLoan actor={user.actor} q={q ?? ''} action="/loans/part-release" linkLabel="partRelease" path={(id) => `/loans/${id}/part-release`} />
    </div>
  );
}
