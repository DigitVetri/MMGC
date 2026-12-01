// Owner: 3b track F. Policies: list, editor per type, versions, pause.
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage3bPlaceholder } from '@/components/stage3b-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'policies.manage' });
  const t = await getTranslations('policies');
  return <Stage3bPlaceholder title={t('title')} subtitle={t('subtitle')} />;
}
