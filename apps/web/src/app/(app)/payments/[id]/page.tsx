// Owner: 3b track A. One receipt: split, balance after, receipt PDF, wa.me message.
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage3bPlaceholder } from '@/components/stage3b-placeholder';
import { requireUser } from '@/server/session';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await params;
  await requireUser({ permission: 'loans.view' });
  const t = await getTranslations('payments');
  return <Stage3bPlaceholder title={t('detailTitle')} />;
}
