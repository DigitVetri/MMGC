// Owner: Stage 5 track E. /takeovers/intelligence (PDF §11.6). Placeholder until the track lands (keep the gate and the h1).
import { getTranslations } from 'next-intl/server';
import { Stage5Placeholder } from '@/components/stage5-placeholder';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function Page() {
  await requireUser({ permission: 'takeover.intelligence.view' });
  const t = await getTranslations('takeoverReports');
  return <Stage5Placeholder title={t('title')} subtitle={t('subtitle')} />;
}
