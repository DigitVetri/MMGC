// Owner: 3b track C. Find a loan to close (the start screen’s "Close a loan").
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage3bPlaceholder } from '@/components/stage3b-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'closing.request' });
  const t = await getTranslations('closing');
  return <Stage3bPlaceholder title={t('title')} subtitle={t('subtitle')} />;
}
