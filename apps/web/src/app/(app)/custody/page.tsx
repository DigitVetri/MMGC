// Owner: Stage 4 track A. My hand-overs: to receive, started by me, lots I hold (phone-first cards).
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage4Placeholder } from '@/components/stage4-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'custody.view' });
  const t = await getTranslations('custody');
  return <Stage4Placeholder title={t('title')} subtitle={t('subtitle')} />;
}
