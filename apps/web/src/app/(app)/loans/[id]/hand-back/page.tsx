// Owner: 3b track C. Start the RETURN_TO_CUSTOMER hand-over (Stage 4 custody; a witness receives on their own phone).
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage3bPlaceholder } from '@/components/stage3b-placeholder';
import { requireUser } from '@/server/session';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await params;
  await requireUser({ permission: 'custody.handover.give' });
  const t = await getTranslations('closing');
  return <Stage3bPlaceholder title={t('handbackTitle')} />;
}
