// Owner: Stage 5 track A. /lenders — the lender master and payment accounts. Placeholder until the track lands (keep the gate and the h1).
import { getTranslations } from 'next-intl/server';
import { Stage5Placeholder } from '@/components/stage5-placeholder';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function Page() {
  await requireUser({ anyPermission: ['lenders.add', 'lenders.manage', 'lenderAccounts.record', 'lenderAccounts.verify'] });
  const t = await getTranslations('lenders');
  return <Stage5Placeholder title={t('title')} subtitle={t('subtitle')} />;
}
