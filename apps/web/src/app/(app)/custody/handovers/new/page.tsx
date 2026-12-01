// Owner: Stage 4 track A. Start a hand-over: lot → destination → confirm.
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage4Placeholder } from '@/components/stage4-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'custody.handover.give' });
  const t = await getTranslations('custody');
  return <Stage4Placeholder title={t('handoverNewTitle')} />;
}
