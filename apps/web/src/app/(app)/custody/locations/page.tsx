// Owner: Stage 4 track B. Lockers per branch (create, rename, switch off when empty).
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage4Placeholder } from '@/components/stage4-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'custody.locations.manage' });
  const t = await getTranslations('lockers');
  return <Stage4Placeholder title={t('title')} subtitle={t('subtitle')} />;
}
