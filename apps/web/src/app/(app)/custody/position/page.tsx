// Owner: Stage 4 track D. Gold position by location / concern / purity / status, drill-down, export.
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage4Placeholder } from '@/components/stage4-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'goldPosition.view' });
  const t = await getTranslations('goldPosition');
  return <Stage4Placeholder title={t('title')} subtitle={t('subtitle')} />;
}
