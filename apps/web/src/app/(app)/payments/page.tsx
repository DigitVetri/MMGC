// Owner: 3b track A. Today’s receipts (my branch); a receipt opens /payments/[id].
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage3bPlaceholder } from '@/components/stage3b-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'payments.post' });
  const t = await getTranslations('payments');
  return <Stage3bPlaceholder title={t('title')} subtitle={t('subtitle')} />;
}
