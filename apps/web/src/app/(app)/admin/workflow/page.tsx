// Owner: 3a track C. Placeholder from the 3a contracts task; replace with the real screen.
import { getTranslations } from 'next-intl/server';
import { ComingThisStage } from '@/components/coming-this-stage';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'workflow.manage' });
  const t = await getTranslations('workflow');
  return <ComingThisStage title={t('chainsTitle')} subtitle={t('chainsSubtitle')} />;
}
