// Owner: 3a track D. Placeholder from the 3a contracts task; replace with the real screen.
import { getTranslations } from 'next-intl/server';
import { ComingThisStage } from '@/components/coming-this-stage';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'payout.check' });
  const t = await getTranslations('payout');
  return <ComingThisStage title={t('title')} subtitle={t('subtitle')} />;
}
