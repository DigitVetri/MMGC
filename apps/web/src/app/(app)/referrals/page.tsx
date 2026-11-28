// Owner: T4. Placeholder from T0; replace with the real screen.
import { getTranslations } from 'next-intl/server';
import { ComingThisStage } from '@/components/coming-this-stage';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'referrals.manage' });
  const t = await getTranslations('relationships');
  return <ComingThisStage title={t('referralsTitle')} subtitle={t('referralsSubtitle')} />;
}
