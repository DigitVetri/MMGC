// Owner: 3b track C. Part release — ?request=<id> resumes a returned LOAN_PART_RELEASE.
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage3bPlaceholder } from '@/components/stage3b-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'partRelease.request' });
  const t = await getTranslations('partRelease');
  return <Stage3bPlaceholder title={t('title')} subtitle={t('subtitle')} />;
}
