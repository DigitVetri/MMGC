// Owner: 3b track E. EMI loans with an overdue instalment.
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage3bPlaceholder } from '@/components/stage3b-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'loans.view' });
  const t = await getTranslations('emi');
  return <Stage3bPlaceholder title={t('overdueTitle')} subtitle={t('overdueSubtitle')} />;
}
