// Owner: Stage 5 track E. /takeovers/opening — takeovers running at go-live (S5-Q4). Placeholder until the track lands (keep the gate and the h1).
import { getTranslations } from 'next-intl/server';
import { Stage5Placeholder } from '@/components/stage5-placeholder';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function Page() {
  await requireUser({ anyPermission: ['takeover.opening.record', 'takeover.opening.confirm'] });
  const t = await getTranslations('takeoverReports');
  return <Stage5Placeholder title={t('openingTitle')} subtitle={t('openingSubtitle')} />;
}
