// Owner: Stage 5 track A. /takeovers/new — the customer (by CID), concern, expected outcome and the switch reason; the
// lender loans, receipts, estimate and submit follow on the takeover's own page. Funding is offered only while
// takeoverFunding.enabled is on (and the person manages funding).
import { getTranslations } from 'next-intl/server';
import { can, getSetting, getSettingStrict, listConcerns } from '@mmgc/platform';
import { Card, CardBody, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { StartTakeoverForm } from '../_a/views';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: { searchParams: Promise<{ funding?: string }> }) {
  const user = await requireUser({ permission: 'takeover.raise' });
  const t = await getTranslations('takeovers');
  const db = getDb();
  const [concerns, lists, funding] = await Promise.all([
    listConcerns(db, { activeOnly: true }), getSetting(db, 'takeover.lists'), getSettingStrict(db, 'takeoverFunding.enabled').catch(() => null),
  ]);
  const fundingOn = funding === true && can(user.actor, 'takeoverFunding.manage');
  const askedFunding = (await searchParams).funding === '1';
  const outcomes = [
    { value: 'LOAN', label: t('outcomes.LOAN') }, { value: 'SALE', label: t('outcomes.SALE') },
    ...(fundingOn ? [{ value: 'FUNDING', label: t('outcomes.FUNDING') }] : []),
  ];
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={t('newTitle')} subtitle={t('newSubtitle')} />
      {askedFunding && !fundingOn && <p className="text-sm text-muted">{t('new.fundingOff')}</p>}
      <Card>
        <CardBody>
          <StartTakeoverForm concerns={concerns.map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))} outcomes={outcomes}
            reasons={lists.switchReasons.map((r) => ({ code: r.code, label: r.label }))} />
        </CardBody>
      </Card>
    </div>
  );
}
