// Owner: Stage 4 track A. Start a hand-over: find the lot → where it goes (a counter / locker with a named person or
// anyone of a role there, or a person) → optional photos, location when a person carries it → two-step confirm.
// The receiver then confirms on their own phone. A frozen lot goes only to the OH verifying it.
import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { handoverStartOptions, type StartOptions } from '@mmgc/custody';
import { isUuid } from '@mmgc/domain';
import { NotFoundError } from '@mmgc/platform';
import { Alert, Card, CardBody, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { lotPlace } from '../../_components/cards';
import { StartHandoverForm } from '../../_components/forms';
import { grams } from '../../_components/format';
import { LotSearch } from '../../_components/lot-search';

const ROLES = ['MD', 'OH', 'LOCKER', 'APPRAISER', 'FIELD_RUNNER', 'BANKER', 'OPERATIONS'] as const;

export default async function Page({ searchParams }: { searchParams: Promise<{ lot?: string }> }) {
  const user = await requireUser({ permission: 'custody.handover.give' });
  const { lot: lotId } = await searchParams;
  const t = await getTranslations('custody');
  if (!lotId || !isUuid(lotId)) {
    return (
      <div className="space-y-6">
        <PageHeader title={t('handoverNewTitle')} subtitle={t('start.chooseLot')} />
        <Card><CardBody><LotSearch linkTo="handover" /></CardBody></Card>
      </div>
    );
  }
  let options: StartOptions;
  try {
    options = await handoverStartOptions(getDb(), user.actor, lotId);
  } catch (e) {
    if (!(e instanceof NotFoundError)) throw e;
    return (
      <div className="space-y-6">
        <PageHeader title={t('handoverNewTitle')} />
        <Alert tone="warn">{t('notFound')}</Alert>
        <Link href="/custody/handovers/new" className={buttonClass('secondary')}>{t('findLot')}</Link>
      </div>
    );
  }
  const roleLabels = Object.fromEntries(ROLES.map((r) => [r, t(`roles.${r}`)]));
  return (
    <div className="space-y-6">
      <PageHeader title={t('handoverNewTitle')} subtitle={`${t('start.lotSummary', { lotNo: options.lot.lotNo, gross: grams(options.lot.referenceGrossMg) })} · ${lotPlace(t, options.lot)}`} />
      {options.blocked ? (
        <div className="space-y-3">
          <Alert tone="warn">{t(`start.blocked.${options.blocked}`)}</Alert>
          <Link href={`/custody/lots/${options.lot.id}`} className={buttonClass('secondary')}>{t('lotTitle')} {options.lot.lotNo}</Link>
        </div>
      ) : (
        <Card><CardBody><StartHandoverForm options={options} scopeId={randomUUID()} roleLabels={roleLabels} /></CardBody></Card>
      )}
    </div>
  );
}
