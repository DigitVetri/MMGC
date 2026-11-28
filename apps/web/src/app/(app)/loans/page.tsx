// Owner: 3a track F. Placeholder from the 3a contracts task; replace with the real screen.
import { getTranslations } from 'next-intl/server';
import { ComingThisStage } from '@/components/coming-this-stage';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'loans.view' });
  const t = await getTranslations('goldLoan');
  return <ComingThisStage title={t('title')} subtitle={t('subtitle')} />;
}
