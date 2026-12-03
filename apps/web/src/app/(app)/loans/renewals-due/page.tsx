// Owner: 3b track B. Loans at or near maturity (servicing.renewalOfferDaysBeforeMaturity) — the list Stage 6's reminders read later.
import { getTranslations } from 'next-intl/server';
import { listRenewalsDue } from '@mmgc/lending';
import { Alert, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { dayText } from '../top-up/format';
import { DueList } from './due-list';

/** Final review P-M12: the list shows at most CAP rows and says so when it is full. */
const CAP = 500;

export default async function Page() {
  const user = await requireUser({ permission: 'renewal.request' });
  const t = await getTranslations('renewal');
  const tc = await getTranslations('common');
  const rows = await listRenewalsDue(getDb(), user.actor, { pageSize: CAP });
  return (
    <div className="space-y-4">
      <PageHeader title={t('dueTitle')} subtitle={t('dueSubtitle')} />
      {rows.length >= CAP && <Alert tone="info">{tc('listCapped', { count: CAP })}</Alert>}
      <DueList rows={rows.map((r) => ({ ...r, outstandingPaise: r.outstandingPaise.toString(), maturityText: dayText(r.maturityDate) }))} />
    </div>
  );
}
