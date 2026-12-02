// Owner: 3b track E. EMI loans with an instalment not paid on time (the list Stage 6's queues read later).
import { getTranslations } from 'next-intl/server';
import { listEmiOverdue } from '@mmgc/lending';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { OverdueList } from './overdue-list';

export default async function Page() {
  const user = await requireUser({ permission: 'loans.view' });
  const t = await getTranslations('emi');
  const rows = await listEmiOverdue(getDb(), user.actor, { pageSize: 200 });
  return (
    <div className="space-y-4">
      <PageHeader title={t('overdueTitle')} subtitle={t('overdueSubtitle')} />
      <OverdueList rows={rows.map((r) => ({ ...r, overduePaise: r.overduePaise.toString() }))} />
    </div>
  );
}
