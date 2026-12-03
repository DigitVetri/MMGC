// Owner: Stage 4 track A. One hand-over: the receiver re-weighs (big gram input, live difference vs reference),
// photographs and confirms on their own phone (two-step); the giver (or the branch OH) may cancel it with a reason. After receipt it shows
// the outcome — RECEIVED, or RECEIVED_FROZEN (the gold is with the receiver, frozen). Unknown / out-of-scope ids show an
// in-page message.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getHandoverView, type HandoverView } from '@mmgc/custody';
import { NotFoundError } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ageText, handoverSide } from '../../_components/cards';
import { CancelHandoverForm, ReceiveForm } from '../../_components/forms';
import { grams, istDayTime, signedGrams } from '../../_components/format';

export default async function Page({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ started?: string; received?: string; cancelled?: string }>;
}) {
  const user = await requireUser({ permission: 'custody.view' });
  const { id } = await params;
  const flash = await searchParams;
  const t = await getTranslations('custody');
  let v: HandoverView;
  try {
    v = await getHandoverView(getDb(), user.actor, id);
  } catch (e) {
    if (!(e instanceof NotFoundError)) throw e;
    return (
      <div className="space-y-6">
        <PageHeader title={t('handoverTitle')} />
        <Alert tone="warn">{t('notFound')}</Alert>
        <Link href="/custody" className={buttonClass('secondary')}>{t('backToCustody')}</Link>
      </div>
    );
  }
  const h = v.handover;
  const pending = h.status === 'PENDING_RECEIPT';
  const diff = v.received?.differenceMg ?? null;
  return (
    <div className="space-y-6">
      <PageHeader title={`${t('handoverTitle')} ${h.ref}`} subtitle={`${t('lotTitle')} ${h.lotNo}`} />
      {flash.started && pending && <Alert tone="ok">{t('start.started', { ref: h.ref })}</Alert>}
      {flash.received && h.status === 'RECEIVED' && <Alert tone="ok">{t('receive.received', { lotNo: h.lotNo })}</Alert>}
      {flash.received && h.status === 'RECEIVED_FROZEN' && <Alert tone="danger">{t('receive.receivedFrozen', { diff: diff === null ? '' : signedGrams(diff) })}</Alert>}
      {flash.cancelled && h.status === 'CANCELLED' && <Alert tone="ok">{t('receive.cancelled')}</Alert>}
      {pending && v.toleranceUnset && <Alert tone="warn">{t('toleranceUnset')}</Alert>}
      <Card>
        <CardBody>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="text-muted">{t('receive.from')}</dt><dd className="font-medium">{handoverSide(t, h.from)}</dd></div>
            <div><dt className="text-muted">{t('receive.to')}</dt><dd className="font-medium">{handoverSide(t, h.to)}</dd></div>
            <div>
              <dt className="text-muted">{t('receive.started')}</dt>
              <dd className="flex flex-wrap items-center gap-2">
                {istDayTime(h.startedAt)}
                {pending && <Badge tone={h.ageMinutes >= 60 ? 'warn' : 'neutral'}>{t('home.waitingFor', { age: ageText(t, h.ageMinutes) })}</Badge>}
              </dd>
            </div>
            <div>
              <dt className="text-muted">{t('lot.status')}</dt>
              <dd className="flex flex-wrap gap-1">
                <Badge tone={h.status === 'RECEIVED_FROZEN' ? 'danger' : h.status === 'RECEIVED' ? 'ok' : 'neutral'}>{t(`handoverStatus.${h.status}`)}</Badge>
                {h.purpose !== 'TRANSFER' && <Badge tone="warn">{t(`purpose.${h.purpose}`)}</Badge>}
              </dd>
            </div>
            <div className="sm:col-span-2"><dt className="text-muted">{t('lot.referenceGross')}</dt>
              <dd className="tabular-nums">{t('receive.reference', { gross: grams(h.referenceGrossMg), net: grams(h.referenceNetMg) })}</dd></div>
          </dl>
          {h.partialJewelCount !== null && (
            <p className="mt-3 text-sm font-medium" data-testid="partial-return">{t('receive.partialReturn', { count: h.partialJewelCount })}</p>
          )}
          {!pending && v.received && (
            <p className="mt-3 text-sm">
              {t(`receive.done.${h.status as 'RECEIVED'}`, { name: v.received.byName ?? '', at: v.received.at ? istDayTime(v.received.at) : '', diff: diff === null ? '' : signedGrams(diff) })}
            </p>
          )}
          {h.status === 'CANCELLED' && <p className="mt-3 text-sm">{t('receive.done.CANCELLED', { reason: h.cancelReason ?? '' })}</p>}
          <p className="mt-3"><Link href={`/custody/lots/${v.lot.id}`} className="inline-flex min-h-11 items-center underline">{t('lotTitle')} {v.lot.lotNo}</Link></p>
        </CardBody>
      </Card>

      {pending && v.canReceive && (
        <Card>
          <CardHeader title={t('handoverTitle')} />
          <CardBody>
            <ReceiveForm handoverId={h.id} lotId={v.lot.id} referenceGrossMg={h.referenceGrossMg} toleranceMg={v.toleranceMg}
              gpsRequired={v.gpsRequired} rule={v.runnerLocationRule} />
          </CardBody>
        </Card>
      )}
      {pending && !v.canReceive && v.cannotReceiveReason && v.cannotReceiveReason !== 'GIVER' && (
        <Alert tone="warn">{t(`receive.cannot.${v.cannotReceiveReason}`)}</Alert>
      )}
      {pending && v.canCancel && (
        <Card>
          <CardHeader title={t('receive.cancelTitle')} />
          <CardBody className="space-y-3">
            <p className="text-sm text-muted">{t(v.cancelAsOh ? 'receive.cancelAsOh' : 'receive.cannot.GIVER')}</p>
            <CancelHandoverForm handoverId={h.id} lotId={v.lot.id} />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
