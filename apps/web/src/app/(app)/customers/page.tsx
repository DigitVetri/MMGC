// Owner: T2. Placeholder from T0; replace with the real screen.
import { getTranslations } from 'next-intl/server';
import { ComingThisStage } from '@/components/coming-this-stage';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'customers.view' });
  const t = await getTranslations('customers');
  return <ComingThisStage title={t('title')} subtitle={t('subtitle')} />;
}
