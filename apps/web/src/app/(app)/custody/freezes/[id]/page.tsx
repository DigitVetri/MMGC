// Owner: Stage 4 track A. A frozen lot: why and when, the verification (an OH designates themselves; the holder hands
// the lot to that OH, or the OH holding it weighs it in place), the OH's unfreeze proposal and a different person's —
// an MD's — decision (PDF §17 dual verification; Q7). Each person sees only the step they may take, and why not
// otherwise. Unknown / out-of-scope ids show an in-page message.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { custodySettings, getFreezePage, type FreezePage } from '@mmgc/custody';
import { NotFoundError, can } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { lotPlace } from '../../_components/cards';
import { DecideUnfreezeForm, DesignateForm, ProposeUnfreezeForm, WeighForVerificationForm } from '../../_components/forms';
import { grams, istDayTime, signedGrams } from '../../_components/format';

export default async function Page({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireUser({ permission: 'custody.view' });
  const { id } = await params;
  const flash = await searchParams;
  const t = await getTranslations('custody');
  const db = getDb();
  let p: FreezePage;
  try {
    p = await getFreezePage(db, user.actor, id);
  } catch (e) {
    if (!(e instanceof NotFoundError)) throw e;
    return (
      <div className="space-y-6">
        <PageHeader title={t('freezeTitle')} />
        <Alert tone="warn">{t('notFound')}</Alert>
        <Link href="/custody" className={buttonClass('secondary')}>{t('backToCustody')}</Link>
      </div>
    );
  }
  const { freeze: f, lot } = p;
  const open = !f.unfrozenAt;
  const pending = p.requests.find((r) => r.decision === null) ?? null;
  const { weightToleranceMg: toleranceMg } = await custodySettings(db);
  const { actor } = user;
  return (
    <div className="space-y-6">
      <PageHeader title={`${t('freezeTitle')} ${lot.lotNo}`} subtitle={t('freeze.summary', { lotNo: lot.lotNo, at: istDayTime(f.raisedAt) })} />
      {flash.designated && <Alert tone="ok">{p.can.weigh ? t('freeze.designatedHolding') : t('freeze.designated')}</Alert>}
      {flash.weighed && <Alert tone="ok">{t('freeze.weighed')}</Alert>}
      {flash.proposed && <Alert tone="ok">{t('freeze.proposed')}</Alert>}
      {flash.approved && <Alert tone="ok">{t('freeze.approved')}</Alert>}
      {flash.rejected && <Alert tone="ok">{t('freeze.rejected')}</Alert>}
      {open ? (
        <div role="alert" className="rounded-xl border border-danger/40 bg-danger-soft p-4 text-danger">
          <p className="font-medium">{t('lot.frozenBanner', { cause: t(`cause.${f.cause}`) })}</p>
        </div>
      ) : <Alert tone="ok">{t('freeze.unfrozen', { at: istDayTime(f.unfrozenAt!) })}</Alert>}
      <Card>
        <CardBody>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="text-muted">{t('freeze.cause')}</dt><dd className="font-medium">{t(`cause.${f.cause}`)}</dd></div>
            <div><dt className="text-muted">{t('freeze.raisedBy')}</dt><dd>{f.raisedByName ?? t('freeze.system')}</dd></div>
            {f.differenceMg !== null && (
              <div><dt className="text-muted">{t('freeze.difference')}</dt><dd className="font-medium tabular-nums text-danger">{signedGrams(f.differenceMg)}</dd></div>
            )}
            {f.note && <div className="sm:col-span-2"><dt className="text-muted">{t('freeze.note')}</dt><dd>{f.note}</dd></div>}
            {f.handoverId && (
              <div><dt className="text-muted">{t('freeze.handover')}</dt>
                <dd><Link href={`/custody/handovers/${f.handoverId}`} className="inline-flex min-h-11 items-center tabular-nums underline">{f.handoverRef}</Link></dd></div>
            )}
            <div><dt className="text-muted">{t('lot.place')}</dt><dd>{lotPlace(t, lot)}</dd></div>
            <div><dt className="text-muted">{t('lot.referenceGross')}</dt><dd className="tabular-nums">{grams(lot.referenceGrossMg)} · {t('lot.referenceNet')} {grams(lot.referenceNetMg)}</dd></div>
            {open && <div><dt className="text-muted">{t('freeze.verifier')}</dt><dd>{f.designatedOhName ?? t('freeze.noVerifier')}</dd></div>}
            {p.laterFlags.length > 0 && (
              <div className="sm:col-span-2"><dt className="text-muted">{t('freeze.laterFlags')}</dt>
                <dd><ul className="space-y-1">
                  {p.laterFlags.map((fl, i) => (
                    <li key={i}><span className="text-muted">{fl.byName ? t('freeze.laterFlag', { name: fl.byName, at: istDayTime(fl.at) }) : t('freeze.laterFlagSystem', { at: istDayTime(fl.at) })}:</span> {fl.note}</li>
                  ))}
                </ul></dd></div>
            )}
          </dl>
          <p className="mt-3"><Link href={`/custody/lots/${lot.id}`} className="inline-flex min-h-11 items-center underline">{t('lotTitle')} {lot.lotNo}</Link></p>
        </CardBody>
      </Card>

      {open && (p.can.designate || p.can.handToVerifier || p.can.weigh || p.verification) && (
        <Card>
          <CardHeader title={t('freeze.verifier')} />
          <CardBody className="space-y-4">
            {p.verification
              ? <p className="text-sm tabular-nums">{t('freeze.verification', { weight: grams(p.verification.weighedGrossMg), at: istDayTime(p.verification.at), diff: signedGrams(p.verification.differenceMg) })}</p>
              : <p className="text-sm text-muted">{t('freeze.noVerification')}</p>}
            {p.can.designate && <DesignateForm freezeId={f.id} />}
            {p.can.handToVerifier && (
              <Link href={`/custody/handovers/new?lot=${lot.id}`} className={buttonClass('primary')}>{t('freeze.handToVerifier', { name: f.designatedOhName ?? '' })}</Link>
            )}
            {p.can.weigh && (
              <div className="space-y-3">
                <h3 className="font-semibold">{t('freeze.weighTitle')}</h3>
                <p className="text-sm text-muted">{t('freeze.weighHint')}</p>
                <WeighForVerificationForm freezeId={f.id} lotId={lot.id} referenceGrossMg={lot.referenceGrossMg} toleranceMg={toleranceMg} />
              </div>
            )}
          </CardBody>
        </Card>
      )}

      {p.requests.length > 0 && (
        <Card>
          <CardHeader title={t('freeze.requests')} />
          <ul className="divide-y divide-line">
            {p.requests.map((r) => (
              <li key={r.id} className="space-y-1 px-4 py-3 text-sm">
                <p className="text-muted">{t('freeze.proposedBy', { name: r.proposedByName, at: istDayTime(r.proposedAt) })}</p>
                <p>{r.investigationNote}</p>
                {r.correction && (
                  <p className="tabular-nums">{t('freeze.correction', {
                    gross: grams(r.correction.grossMg), net: grams(r.correction.netMg), count: r.correction.photoCount, reason: r.correction.reason,
                  })}</p>
                )}
                {r.decision
                  ? <p><Badge tone={r.decision === 'APPROVE' ? 'ok' : 'neutral'}>{t(`freeze.decision.${r.decision}`, { name: r.decidedByName ?? '', at: r.decidedAt ? istDayTime(r.decidedAt) : '' })}</Badge>{r.decisionNote ? ` ${r.decisionNote}` : ''}</p>
                  : <p className="text-muted">{t('freeze.waiting')}</p>}
                {r.stale && <Alert tone="warn">{t(`freeze.stale.${r.stale.kind}`, { ref: r.stale.kind === 'NOT_FOUND_IN_AUDIT' ? r.stale.auditRef : '' })}</Alert>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {open && pending && p.can.decide && (
        <Card>
          <CardHeader title={t('freeze.decideTitle')} />
          <CardBody><DecideUnfreezeForm freezeId={f.id} requestId={pending.id} canApprove={!pending.stale} /></CardBody>
        </Card>
      )}
      {open && pending && !p.can.decide && p.decideBlocked && can(actor, 'custody.unfreeze.confirm') && <Alert tone="info">{t(`freeze.decideBlocked.${p.decideBlocked}`)}</Alert>}

      {open && p.can.propose && p.verification && (
        <Card>
          <CardHeader title={t('freeze.proposeTitle')} />
          <CardBody>
            <ProposeUnfreezeForm freezeId={f.id} lotId={lot.id} verificationEventId={p.verification.eventId} allowCorrection={p.allowReferenceCorrection} />
          </CardBody>
        </Card>
      )}
      {open && !p.can.propose && p.proposeBlocked && p.proposeBlocked !== 'OPEN_REQUEST' && can(actor, 'custody.unfreeze.propose') && (
        <Alert tone="info">{t(`freeze.proposeBlocked.${p.proposeBlocked}`)}</Alert>
      )}
    </div>
  );
}
