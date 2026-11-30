// Owner: 3a track E. Placeholder from the 3a contracts task; replace with the real screen.
import { getTranslations } from 'next-intl/server';
import { ComingThisStage } from '@/components/coming-this-stage';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'templates.manage' });
  const t = await getTranslations('pdf');
  return <ComingThisStage title={t('templatesTitle')} subtitle={t('templatesSubtitle')} />;
}
