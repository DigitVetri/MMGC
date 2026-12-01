// Owner: 3b track B. Loans whose gold now allows a top-up (computed on read from the latest approved rate).
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage3bPlaceholder } from '@/components/stage3b-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'topup.request' });
  const t = await getTranslations('topUp');
  return <Stage3bPlaceholder title={t('eligibleTitle')} subtitle={t('eligibleSubtitle')} />;
}
