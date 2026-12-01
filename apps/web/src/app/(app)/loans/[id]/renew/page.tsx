// Owner: 3b track B. Renew this loan (quote, scheme, request, completion at the counter).
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage3bPlaceholder } from '@/components/stage3b-placeholder';
import { requireUser } from '@/server/session';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await params;
  await requireUser({ permission: 'renewal.request' });
  const t = await getTranslations('renewal');
  return <Stage3bPlaceholder title={t('title')} subtitle={t('subtitle')} />;
}
