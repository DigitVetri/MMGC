// Owner: Stage 4 track A. The lot page: where it is, who is accountable, status, reference, the frozen banner with the
// next step, the open hand-over, the custody record (events, hand-overs, freezes, unfreezes, lot changes), and the
// photos side by side — the lot's reference photos, its jewels' appraisal photos (3a) and each weighing's photos.
// An unknown or out-of-scope id shows an in-page message (never a 404 that would tell whether the lot exists).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getLotPage, lotPhotoSets, type LotPage, type LotPhotoSet } from '@mmgc/custody';
import { NotFoundError, can } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, EmptyState, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { handoverSide, lotPlace } from '../../_components/cards';
import { FlagLotForm } from '../../_components/forms';
import { grams, istDayTime, signedGrams } from '../../_components/format';

const photoUrl = (lotId: string, sourceId: string, n: number) => `/custody/lots/${lotId}/photos/${sourceId}/${n}`;

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ flagged?: string }> }) {
  const user = await requireUser({ permission: 'custody.view' });
  const { actor } = user;
  const { id } = await params;
  const { flagged } = await searchParams;
  const t = await getTranslations('custody');
  const db = getDb();
  let page: LotPage;
  let photos: LotPhotoSet[];
  try {
    page = await getLotPage(db, actor, id);
    photos = await lotPhotoSets(db, actor, id);
  } catch (e) {
    if (!(e instanceof NotFoundError)) throw e;
    return (
      <div className="space-y-6">
        <PageHeader title={t('lotTitle')} />
        <Alert tone="warn">{t('notFound')}</Alert>
        <Link href="/custody/lots" className={buttonClass('secondary')}>{t('findLot')}</Link>
      </div>
    );
  }
  const { lot, openFreeze, openHandover, timeline, loan } = page;
  const canGive = can(actor, 'custody.handover.give') && !lot.frozen && !openHandover && lot.status !== 'RELEASED';
  const canFlag = can(actor, 'custody.freeze.flag', { branchId: lot.branchId }) && !lot.frozen && lot.status !== 'RELEASED';
  return (
    <div className="space-y-6">
      <PageHeader
        title={`${t('lotTitle')} ${lot.lotNo}`}
        subtitle={lotPlace(t, lot)}
        actions={canGive ? <Link href={`/custody/handovers/new?lot=${lot.id}`} className={buttonClass('primary')}>{t('lot.handOver')}</Link> : undefined}
      />
      {flagged && <Alert tone="ok">{t('lot.flagged')}</Alert>}
      {openFreeze && (
        <div role="alert" className="space-y-2 rounded-xl border border-danger/40 bg-danger-soft p-4 text-danger">
          <p className="font-medium">{t('lot.frozenBanner', { cause: t(`cause.${openFreeze.cause}`) })}</p>
          <p className="text-sm">{openFreeze.designatedOhName ? t('lot.frozenNextVerify', { name: openFreeze.designatedOhName }) : t('lot.frozenNextDesignate')}</p>
          <Link href={`/custody/freezes/${openFreeze.id}`} className={buttonClass('secondary')}>{t('lot.openFreeze')}</Link>
        </div>
      )}
      {openHandover && (
        <Alert tone="info">
          {t('lot.openHandover', { ref: openHandover.ref, to: handoverSide(t, openHandover.to) })}{' '}
          <Link href={`/custody/handovers/${openHandover.id}`} className="underline">{t('lot.openHandoverLink', { ref: openHandover.ref })}</Link>
        </Alert>
      )}
      <Card>
        <CardBody>
          <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
            <div><dt className="text-muted">{t('lot.place')}</dt><dd className="font-medium">{lotPlace(t, lot)}</dd></div>
            <div><dt className="text-muted">{t('lot.holder')}</dt><dd className="font-medium">{lot.holderName ?? '—'}</dd></div>
            <div>
              <dt className="text-muted">{t('lot.status')}</dt>
              <dd className="flex flex-wrap gap-1"><Badge>{t(`status.${lot.status}`)}</Badge>{lot.frozen && <Badge tone="danger">{t('status.frozen')}</Badge>}</dd>
            </div>
            <div><dt className="text-muted">{t('lot.referenceGross')}</dt><dd className="font-medium tabular-nums">{grams(lot.referenceGrossMg)}</dd></div>
            <div><dt className="text-muted">{t('lot.referenceNet')}</dt><dd className="font-medium tabular-nums">{grams(lot.referenceNetMg)}</dd></div>
            {loan && (
              <div>
                <dt className="text-muted">{t('lot.loan')}</dt>
                <dd><Link href={`/loans/${loan.id}`} className="inline-flex min-h-11 items-center tabular-nums underline">{loan.subHead}</Link></dd>
              </div>
            )}
          </dl>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={t('lot.photosTitle')} />
        <CardBody className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            {photos.map((s) => (
              <figure key={s.sourceId} className="space-y-2">
                <figcaption className="text-sm text-muted">
                  {s.kind === 'REFERENCE' ? t('lot.referencePhotos') : t('lot.jewel', {
                    lineNo: s.jewel!.lineNo, description: s.jewel!.description, purity: `${s.jewel!.purityPpt / 10}%`,
                    gross: grams(s.jewel!.grossMg), net: grams(s.jewel!.netMg),
                  })}
                </figcaption>
                {s.count ? (
                  <div className="flex flex-wrap gap-2">
                    {Array.from({ length: s.count }, (_, i) => (
                      <a key={i} href={photoUrl(lot.id, s.sourceId, i + 1)} target="_blank" rel="noreferrer" className="block">
                        <img src={photoUrl(lot.id, s.sourceId, i + 1)} alt={t('lot.photoAlt', { n: i + 1, what: s.kind === 'REFERENCE' ? lot.lotNo : `${lot.lotNo} / ${s.jewel!.lineNo}` })}
                          className="size-24 rounded-lg border border-line object-cover" loading="lazy" />
                      </a>
                    ))}
                  </div>
                ) : <p className="text-sm text-muted">{t('lot.noPhotos')}</p>}
              </figure>
            ))}
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={t('timeline.title')} />
        {timeline.length ? (
          <ol className="divide-y divide-line">
            {timeline.map((e, i) => (
              <li key={`${e.kind}-${e.eventId ?? i}-${e.at.getTime()}`} className="space-y-1 px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">
                    {e.kind === 'EVENT' ? t(`event.${e.detail}`) : e.kind === 'FREEZE' ? t('timeline.FREEZE', { detail: t(`cause.${e.detail}`) })
                      : e.kind === 'CHANGE' ? t(`change.${e.detail}`) : e.kind === 'HANDOVER_STARTED' ? t('timeline.HANDOVER_STARTED', { detail: t(`purpose.${e.detail}`) })
                        : t(`timeline.${e.kind}`)}
                  </span>
                  {e.kind === 'FREEZE' && <Badge tone="danger">{t('status.frozen')}</Badge>}
                  {e.differenceMg !== null && <span className={`tabular-nums ${e.differenceMg !== 0 ? 'text-danger' : 'text-muted'}`}>{t('timeline.difference', { diff: signedGrams(e.differenceMg) })}</span>}
                </div>
                <p className="text-muted">{istDayTime(e.at)}{e.byName ? ` · ${t('timeline.by', { name: e.byName })}` : ''}</p>
                {e.eventId && e.photoCount > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {Array.from({ length: e.photoCount }, (_, n) => (
                      <a key={n} href={photoUrl(lot.id, e.eventId!, n + 1)} target="_blank" rel="noreferrer">
                        <img src={photoUrl(lot.id, e.eventId!, n + 1)} alt={t('lot.photoAlt', { n: n + 1, what: `${lot.lotNo} · ${istDayTime(e.at)}` })}
                          className="size-16 rounded-lg border border-line object-cover" loading="lazy" />
                      </a>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ol>
        ) : <EmptyState title={t('timeline.empty')} />}
      </Card>

      {canFlag && (
        <Card>
          <CardHeader title={t('lot.flagTitle')} />
          <CardBody className="space-y-3">
            <p className="text-sm text-muted">{t('lot.flagHint')}</p>
            <FlagLotForm lotId={lot.id} />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
