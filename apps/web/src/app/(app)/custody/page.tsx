// Owner: Stage 4 track A. My hand-overs (phone-first cards): to receive (mine, or my role at my branch's counter /
// lockers), started by me, lots I hold, and — for the OH and the MDs — the frozen lots. The tolerance banner shows while
// no MD has set the tolerance (any difference freezes).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { listFrozenLots, listMyHandovers } from '@mmgc/custody';
import { can } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, EmptyState, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { HandoverCard, LotCard } from './_components/cards';

export default async function Page() {
  const user = await requireUser({ permission: 'custody.view' });
  const { actor } = user;
  const t = await getTranslations('custody');
  const db = getDb();
  const mine = await listMyHandovers(db, actor);
  const seesFrozen = can(actor, 'custody.verify') || can(actor, 'custody.unfreeze.propose') || can(actor, 'custody.unfreeze.confirm');
  const frozen = seesFrozen ? await listFrozenLots(db, actor) : [];
  const canGive = can(actor, 'custody.handover.give');
  return (
    <div className="space-y-6">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={(
          <>
            <Link href="/custody/lots" className={buttonClass('secondary')}>{t('findLot')}</Link>
            {canGive && <Link href="/custody/handovers/new" className={buttonClass('primary')}>{t('home.startNew')}</Link>}
          </>
        )}
      />
      {mine.toleranceUnset && <Alert tone="warn">{t('toleranceUnset')}</Alert>}
      <div className="grid gap-4 lg:grid-cols-2">
        {can(actor, 'custody.handover.receive') && (
          <Card aria-labelledby="custody-to-receive">
            <div id="custody-to-receive"><CardHeader title={t('home.toReceive')} actions={<Badge tone={mine.toReceive.length ? 'gold' : 'neutral'}>{mine.toReceive.length}</Badge>} /></div>
            {mine.toReceive.length ? (
              <CardBody><ul className="space-y-2">{mine.toReceive.map((h) => <HandoverCard key={h.id} h={h} action="receive" />)}</ul></CardBody>
            ) : <EmptyState title={t('home.toReceiveEmpty')} />}
          </Card>
        )}
        {canGive && (
          <Card aria-labelledby="custody-started">
            <div id="custody-started"><CardHeader title={t('home.startedByMe')} actions={<Badge>{mine.startedByMe.length}</Badge>} /></div>
            {mine.startedByMe.length ? (
              <CardBody><ul className="space-y-2">{mine.startedByMe.map((h) => <HandoverCard key={h.id} h={h} action="open" />)}</ul></CardBody>
            ) : <EmptyState title={t('home.startedByMeEmpty')} />}
          </Card>
        )}
        <Card aria-labelledby="custody-held">
          <div id="custody-held"><CardHeader title={t('home.lotsIHold')} actions={<Badge>{mine.lotsIHold.length}</Badge>} /></div>
          {mine.lotsIHold.length ? (
            <CardBody><ul className="space-y-2">{mine.lotsIHold.map((l) => <LotCard key={l.id} l={l} canGive={canGive} />)}</ul></CardBody>
          ) : <EmptyState title={t('home.lotsIHoldEmpty')} />}
        </Card>
        {seesFrozen && (
          <Card aria-labelledby="custody-frozen">
            <div id="custody-frozen"><CardHeader title={t('home.frozen')} actions={<Badge tone={frozen.length ? 'danger' : 'neutral'}>{frozen.length}</Badge>} /></div>
            {frozen.length ? (
              <CardBody>
                <ul className="space-y-2">
                  {frozen.map((f) => (
                    <LotCard key={f.id} l={f} canGive={false} extra={(
                      <>
                        <Badge tone="warn">{t(`cause.${f.cause}`)}</Badge>
                        {f.awaitingDecision && <Badge tone="gold">{t('home.awaitingDecision')}</Badge>}
                        <Link href={`/custody/freezes/${f.freezeId}`} className="min-h-11 content-center text-sm text-accent underline">{t('lot.openFreeze')}</Link>
                      </>
                    )} />
                  ))}
                </ul>
              </CardBody>
            ) : <EmptyState title={t('home.frozenEmpty')} />}
          </Card>
        )}
      </div>
    </div>
  );
}
