// Owner: 3b track A. Assign a scheme to imported loans (MD; a second MD confirms) — ?request=<id> resumes a returned one.
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getTranslations } from 'next-intl/server';
import { Stage3bPlaceholder } from '@/components/stage3b-placeholder';
import { requireUser } from '@/server/session';

export default async function Page() {
  await requireUser({ permission: 'importedLoans.assignScheme' });
  const t = await getTranslations('importedLoans');
  return <Stage3bPlaceholder title={t('title')} subtitle={t('subtitle')} />;
}
