// Owner: 3b track D. Gold purchases — ?request=<id> opens a returned GOLD_PURCHASE.
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage3bPlaceholder } from '@/components/stage3b-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'purchase.request' });
  const t = await getTranslations('purchase');
  return <Stage3bPlaceholder title={t('title')} subtitle={t('subtitle')} />;
}
