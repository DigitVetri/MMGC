// Owner: 3b track E. EMI loans with an instalment not paid on time (the list Stage 6's queues read later).
import { getTranslations } from 'next-intl/server';
import { listEmiOverdue } from '@mmgc/lending';
import { Alert, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { OverdueList } from './overdue-list';

/** Final review P-M12: the list shows at most CAP rows and says so when it is full. */
const CAP = 200;

export default async function Page() {
  const user = await requireUser({ permission: 'loans.view' });
  const t = await getTranslations('emi');
  const tc = await getTranslations('common');
  const rows = await listEmiOverdue(getDb(), user.actor, { pageSize: CAP });
  return (
    <div className="space-y-4">
      <PageHeader title={t('overdueTitle')} subtitle={t('overdueSubtitle')} />
      {rows.length >= CAP && <Alert tone="info">{tc('listCapped', { count: CAP })}</Alert>}
      <OverdueList rows={rows.map((r) => ({ ...r, overduePaise: r.overduePaise.toString() }))} />
    </div>
  );
}
