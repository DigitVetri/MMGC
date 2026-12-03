// Owner: Stage 5 track B. /takeovers/money-at-risk — age groups, owner, level reached. Placeholder until the track lands (keep the gate and the h1).
import { getTranslations } from 'next-intl/server';
import { Stage5Placeholder } from '@/components/stage5-placeholder';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function Page() {
  await requireUser({ permission: 'moneyAtRisk.view' });
  const t = await getTranslations('moneyAtRisk');
  return <Stage5Placeholder title={t('title')} subtitle={t('subtitle')} />;
}
