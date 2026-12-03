// Owner: Stage 5 track A (host page; contract-owned slot list). /takeovers/[id] — the timeline of every step with its age,
// lender lines, money at risk, documents, conversions. Each section is a track's slot (plan §3.9).
import { getTranslations } from 'next-intl/server';
import { Stage5Placeholder } from '@/components/stage5-placeholder';
import { requireUser } from '@/server/session';
import { CollectionConversion } from './collection-conversion';
import { FundingSection } from './funding-section';
import { LenderLines } from './lender-lines';
import { PayoutsSection } from './payouts-section';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'takeover.view' });
  const { id } = await params;
  const t = await getTranslations('takeovers');
  return (
    <Stage5Placeholder title={t('detailTitle')}>
      <LenderLines actor={user.actor} takeoverId={id} />
      <PayoutsSection actor={user.actor} takeoverId={id} />
      <CollectionConversion actor={user.actor} takeoverId={id} />
      <FundingSection actor={user.actor} takeoverId={id} />
    </Stage5Placeholder>
  );
}
