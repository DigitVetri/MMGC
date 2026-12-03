// Owner: 3b track B. Loans whose gold now allows a top-up (computed on read from the latest approved rate).
import { getTranslations } from 'next-intl/server';
import { listTopUpEligible } from '@mmgc/lending';
import { Alert, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { dayText } from '../top-up/format';
import { EligibleList } from './eligible-list';

/** Final review P-M12: the list shows at most CAP rows and says so when it is full. */
const CAP = 500;

export default async function Page() {
  const user = await requireUser({ permission: 'topup.request' });
  const t = await getTranslations('topUp');
  const tc = await getTranslations('common');
  const rows = await listTopUpEligible(getDb(), user.actor, { pageSize: CAP });
  return (
    <div className="space-y-4">
      <PageHeader title={t('eligibleTitle')} subtitle={t('eligibleSubtitle')} />
      {rows.length >= CAP && <Alert tone="info">{tc('listCapped', { count: CAP })}</Alert>}
      <EligibleList rows={rows.map((r) => ({ ...r, maxTopUpPaise: r.maxTopUpPaise.toString(), rateDateText: dayText(r.rateDate) }))} />
    </div>
  );
}
