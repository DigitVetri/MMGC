// Owner: Stage 4 track C. The OH board: gold held by runners on the move, last ping, value.
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage4Placeholder } from '@/components/stage4-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'goldPosition.view' });
  const t = await getTranslations('transit');
  return <Stage4Placeholder title={t('title')} subtitle={t('subtitle')} />;
}
