// Owner: 3b track C. Find a loan to close (the start screen's "Close a loan").
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@mmgc/ui';
import { requireUser } from '@/server/session';
import { FindLoan } from './find-loan';

export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await requireUser({ permission: 'closing.request' });
  const { q } = await searchParams;
  const t = await getTranslations('closing');
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('find.intro')} />
      <FindLoan actor={user.actor} q={q ?? ''} action="/loans/close" linkLabel="close" path={(id) => `/loans/${id}/close`} />
    </div>
  );
}
