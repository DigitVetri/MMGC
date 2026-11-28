// Owner: 3a track B. Placeholder from the 3a contracts task (review fixes); replace with the queue (listAppraisalQueue).
import { getTranslations } from 'next-intl/server';
import { ComingThisStage } from '@/components/coming-this-stage';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'appraisal.create' });
  const t = await getTranslations('appraisal');
  return <ComingThisStage title={t('queueTitle')} subtitle={t('queueSubtitle')} />;
}
