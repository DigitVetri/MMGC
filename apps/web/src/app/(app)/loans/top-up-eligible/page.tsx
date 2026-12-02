// Owner: 3b track B. Loans whose gold now allows a top-up (computed on read from the latest approved rate).
import { getTranslations } from 'next-intl/server';
import { listTopUpEligible } from '@mmgc/lending';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { dayText } from '../top-up/format';
import { EligibleList } from './eligible-list';

export default async function Page() {
  const user = await requireUser({ permission: 'topup.request' });
  const t = await getTranslations('topUp');
  const rows = await listTopUpEligible(getDb(), user.actor, { pageSize: 500 });
  return (
    <div className="space-y-4">
      <PageHeader title={t('eligibleTitle')} subtitle={t('eligibleSubtitle')} />
      <EligibleList rows={rows.map((r) => ({ ...r, maxTopUpPaise: r.maxTopUpPaise.toString(), rateDateText: dayText(r.rateDate) }))} />
    </div>
  );
}
