// Owner: 3b track E. A bike, car or personal loan (EMI) with the vehicle record — ?request=<id> resumes a returned EMI_LOAN.
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage3bPlaceholder } from '@/components/stage3b-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'emiLoan.request' });
  const t = await getTranslations('emi');
  return <Stage3bPlaceholder title={t('title')} subtitle={t('subtitle')} />;
}
