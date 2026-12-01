// Owner: Stage 4 track D. Insurance policies (MD) and the daily check results.
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage4Placeholder } from '@/components/stage4-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'insurance.view' });
  const t = await getTranslations('insurance');
  return <Stage4Placeholder title={t('title')} subtitle={t('subtitle')} />;
}
