// Owner: T5. Placeholder from T0; replace with the real screen.
import { getTranslations } from 'next-intl/server';
import { ComingThisStage } from '@/components/coming-this-stage';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'import.run' });
  const t = await getTranslations('import');
  return <ComingThisStage title={t('title')} subtitle={t('subtitle')} />;
}
