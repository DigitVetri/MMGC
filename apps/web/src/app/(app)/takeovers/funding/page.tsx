// Owner: Stage 5 track D. /takeovers/funding — expected vs repaid, late. Placeholder until the track lands (keep the gate and the h1).
import { getTranslations } from 'next-intl/server';
import { Stage5Placeholder } from '@/components/stage5-placeholder';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function Page() {
  await requireUser({ anyPermission: ['takeoverFunding.manage', 'takeoverFunding.repayment.record'] });
  const t = await getTranslations('takeoverFunding');
  return <Stage5Placeholder title={t('title')} subtitle={t('subtitle')} />;
}
