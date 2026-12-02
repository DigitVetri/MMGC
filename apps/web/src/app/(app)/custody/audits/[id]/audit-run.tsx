'use client';
// Owner: Stage 4 track B. The audit runner (phone-first: one lot per screen, a big weight input, the camera, a live
// difference against the reference, "Not found" as a two-step button), the countersign step, cancel and the report.
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { AuditDetail, AuditItemRow, AuditMovedLot, AuditPopulation, AuditRunLot, AuditRunSheet } from '@mmgc/custody';
import { formatGrams, parseGramsStrict } from '@mmgc/domain';
import { Alert, Badge, Button, Card, CardBody, CardHeader, Field, Input, Textarea, buttonClass } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { PhotoCapture } from '../../_components/photo-capture';
import { cancelAuditAction, countersignAction, markMissingAction, markMovedAction, startAuditAction, weighAuditLotAction } from '../actions';

const fieldErrors = (s: ActionState) => (s.status === 'error' ? s.fieldErrors ?? {} : {});
function Result({ state, hideFieldErrors }: { state: ActionState; hideFieldErrors?: boolean }) {
  if (state.status === 'error') {
    const extra = hideFieldErrors ? [] : Object.values(state.fieldErrors ?? {});
    return <Alert tone="danger">{[state.message, ...extra].filter((m, i, a) => a.indexOf(m) === i).join(' ')}</Alert>;
  }
  if (state.status === 'ok' && state.message) return <Alert tone="ok">{state.message}</Alert>;
  return null;
}
const signedGrams = (mg: number) => `${mg < 0 ? '−' : mg > 0 ? '+' : '±'}${formatGrams(Math.abs(mg))}`;

export function StartAuditForm({ auditId }: { auditId: string }) {
  const t = useTranslations('audits');
  const { state, pending, onSubmit } = useFormAction(startAuditAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="auditId" value={auditId} />
      <SubmitButton pending={pending} className="h-12 w-full text-base sm:w-auto">{t('start')}</SubmitButton>
      <Result state={state} />
    </form>
  );
}

/** The live readout: weighed gross − reference gross, and whether it will freeze the lot. */
function DifferenceReadout({ typed, referenceGrossMg, toleranceMg }: { typed: string; referenceGrossMg: number; toleranceMg: number }) {
  const t = useTranslations('audits.run');
  let mg: number | null = null;
  try { mg = typed.trim() ? parseGramsStrict(typed) : null; } catch { mg = null; }
  if (mg === null) return <p className="min-h-6 text-sm text-muted" aria-live="polite">{typed.trim() ? t('typeGrams') : t('enterWeight')}</p>;
  const diff = mg - referenceGrossMg;
  const within = Math.abs(diff) <= toleranceMg;
  return (
    <p aria-live="polite" className={`min-h-6 text-base font-semibold tabular-nums ${within ? 'text-ok' : 'text-danger'}`}>
      {within ? t('matches', { diff: signedGrams(diff) }) : t('willFreeze', { diff: signedGrams(diff) })}
    </p>
  );
}

function WeighForm({ auditId, item, referenceGrossMg, toleranceMg, onSubmitted }: {
  auditId: string; item: AuditItemRow; referenceGrossMg: number; toleranceMg: number; onSubmitted: (itemId: string) => void;
}) {
  const t = useTranslations('audits.run');
  const [typed, setTyped] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const { state, pending, onSubmit } = useFormAction(weighAuditLotAction, IDLE as ActionState);
  const fe = fieldErrors(state);
  return (
    <form method="post" onSubmit={(e) => { onSubmitted(item.id); onSubmit(e); }} className="space-y-4" aria-label={t('weighLabel', { lotNo: item.lotNo })}>
      <input type="hidden" name="auditId" value={auditId} />
      <input type="hidden" name="auditItemId" value={item.id} />
      <PhotoCapture lotId={item.lotId} scopeId={item.id} label={t('photos')} hint={t('photosHint')} />
      <Field label={t('weight')} htmlFor={`w-${item.id}`} hint={t('weightHint')} error={fe.weighedGrossGrams}>
        <Input
          id={`w-${item.id}`} name="weighedGrossGrams" inputMode="decimal" autoComplete="off" required value={typed}
          onChange={(e) => setTyped(e.target.value)} className="h-14 text-3xl font-semibold tabular-nums"
        />
      </Field>
      <DifferenceReadout typed={typed} referenceGrossMg={referenceGrossMg} toleranceMg={toleranceMg} />
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" name="photoMismatch" checked={mismatch} onChange={(e) => setMismatch(e.target.checked)} className="size-5" />
        {t('looksDifferent')}
      </label>
      {mismatch && (
        <Field label={t('whatDiffers')} htmlFor={`pm-${item.id}`} error={fe.photoMismatchNote}>
          <Textarea id={`pm-${item.id}`} name="photoMismatchNote" rows={2} required />
        </Field>
      )}
      <Result state={state} hideFieldErrors={Object.keys(fe).length > 0 && !fe.photoKeys} />
      {/* The main action sits within thumb reach on a phone. */}
      <div className="sticky bottom-0 -mx-4 border-t border-line bg-surface px-4 py-3 sm:static sm:mx-0 sm:border-0 sm:p-0">
        <SubmitButton pending={pending} className="h-12 w-full text-base">{t('save')}</SubmitButton>
      </div>
    </form>
  );
}

function MissingForm({ auditId, item, nowAt, onSubmitted }: {
  auditId: string; item: AuditItemRow; nowAt: AuditRunLot['nowAt']; onSubmitted: (itemId: string) => void;
}) {
  const t = useTranslations('audits.run');
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(markMissingAction, IDLE as ActionState);
  const fe = fieldErrors(state);
  return (
    <form method="post" onSubmit={(e) => { onSubmitted(item.id); onSubmit(e); }} className="space-y-3 rounded-lg border border-line p-3">
      <input type="hidden" name="auditId" value={auditId} />
      <input type="hidden" name="auditItemId" value={item.id} />
      <Field
        label={t('whereLooked')} htmlFor={`m-${item.id}`} error={fe.note}
        hint={nowAt ? t('notFoundHintNowAt', { name: nowAt.locationName }) : t('notFoundHint')}
      >
        <Textarea id={`m-${item.id}`} name="note" rows={2} />
      </Field>
      <ConfirmButton resetKey={item.id} pending={pending} label={t('notFound')} confirmLabel={t('notFoundConfirm')} cancelLabel={tc('cancel')} />
      <Result state={state} hideFieldErrors />
    </form>
  );
}

type Place = { kind: string; locationName: string | null; branchCode: string | null; staffName: string | null };
/** Where the custody record puts a moved lot, in words. */
function usePlaceText() {
  const t = useTranslations('audits.place');
  return (p: Place) => {
    if (p.kind === 'COUNTER' || p.kind === 'LOCKER' || p.kind === 'LOCATION') return t('at', { name: p.locationName ?? '—', branch: p.branchCode ?? '—' });
    if (p.kind === 'STAFF') return t('with', { name: p.staffName ?? '—' });
    if (p.kind === 'CUSTOMER') return t('customer');
    return t('institution');
  };
}

/** The lot is not here by its record (decision 1 Dec): no weighing, no "not found" — record it as moved. */
function MovedForm({ auditId, item, movedTo, onSubmitted }: {
  auditId: string; item: AuditItemRow; movedTo: NonNullable<AuditRunLot['movedTo']>; onSubmitted: (itemId: string) => void;
}) {
  const t = useTranslations('audits.run.moved');
  const place = usePlaceText();
  const { state, pending, onSubmit } = useFormAction(markMovedAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={(e) => { onSubmitted(item.id); onSubmit(e); }} className="space-y-3">
      <input type="hidden" name="auditId" value={auditId} />
      <input type="hidden" name="auditItemId" value={item.id} />
      <Alert tone="warn">
        <span className="block font-medium">{t('title')}</span>
        <span className="block">{t('where', { place: place(movedTo) })}</span>
        <span className="block text-sm">{t('hint')}</span>
      </Alert>
      <Result state={state} hideFieldErrors />
      <div className="sticky bottom-0 -mx-4 border-t border-line bg-surface px-4 py-3 sm:static sm:mx-0 sm:border-0 sm:p-0">
        <SubmitButton pending={pending} className="h-12 w-full text-base">{t('button')}</SubmitButton>
      </div>
    </form>
  );
}

export function AuditRunner({ auditId, items, sheet }: { auditId: string; items: AuditItemRow[]; sheet: AuditRunSheet }) {
  const t = useTranslations('audits.run');
  const open = items.filter((i) => i.result === null);
  const [chosen, setChosen] = useState<string | null>(null);
  // The lot last sent: once the refreshed list shows it recorded, say what was saved (the form itself moves on).
  const [lastSent, setLastSent] = useState<string | null>(null);
  const last = lastSent ? items.find((i) => i.id === lastSent && i.result !== null) : undefined;
  const lastAlert = last?.result ? (
    <Alert tone={last.result === 'MATCH' ? 'ok' : 'warn'}>
      {t(`last.${last.result}`, { lotNo: last.lotNo, diff: last.differenceMg === null ? '' : signedGrams(last.differenceMg) })}
    </Alert>
  ) : null;
  const current = open.find((i) => i.id === chosen) ?? open[0];
  if (!current) return <div className="space-y-3">{lastAlert}<Alert tone="ok">{t('allRecorded')}</Alert></div>;
  const idx = open.indexOf(current);
  const ref = sheet.lots.find((l) => l.itemId === current.id);
  return (
    <section aria-labelledby="audit-lot" className="space-y-4">
      {sheet.toleranceUnset && <Alert tone="warn">{t('toleranceUnset')}</Alert>}
      {lastAlert}
      <Card>
        <CardBody className="space-y-4">
          <div className="space-y-1">
            <p className="text-sm text-muted tabular-nums">{t('lotOf', { index: idx + 1, total: open.length })}</p>
            <h2 id="audit-lot" className="font-mono text-3xl font-semibold">{current.lotNo}</h2>
            {ref?.nowAt ? (
              // Moved within the branch after the audit was planned (to the counter or another locker): both places.
              <div className="space-y-2" data-testid="audit-now-at">
                <p className="text-sm text-muted">{t('sampledIn', { name: current.locationName })}</p>
                <Alert tone="warn">
                  <span className="block font-medium">{t('nowAt', { name: ref.nowAt.locationName })}</span>
                  <span className="block">{t('nowAtHint')}</span>
                </Alert>
              </div>
            ) : (
              <p className="text-sm">{t('inLocker', { name: current.locationName })}</p>
            )}
            {ref && <p className="text-base tabular-nums">{t('reference', { gross: formatGrams(ref.referenceGrossMg), net: formatGrams(ref.referenceNetMg) })}</p>}
          </div>
          {ref?.movedTo ? (
            <MovedForm key={`mv:${current.id}`} auditId={auditId} item={current} movedTo={ref.movedTo} onSubmitted={setLastSent} />
          ) : (
            <>
              <WeighForm key={current.id} auditId={auditId} item={current} referenceGrossMg={ref?.referenceGrossMg ?? 0} toleranceMg={sheet.toleranceMg} onSubmitted={setLastSent} />
              <MissingForm key={`m:${current.id}`} auditId={auditId} item={current} nowAt={ref?.nowAt ?? null} onSubmitted={setLastSent} />
            </>
          )}
          {open.length > 1 && (
            <div className="flex justify-between gap-2">
              <Button variant="ghost" className="min-h-11" disabled={idx === 0} onClick={() => setChosen(open[idx - 1]!.id)}>{t('previous')}</Button>
              <Button variant="ghost" className="min-h-11" disabled={idx === open.length - 1} onClick={() => setChosen(open[idx + 1]!.id)}>{t('next')}</Button>
            </div>
          )}
        </CardBody>
      </Card>
    </section>
  );
}

export function CountersignForm({ auditId }: { auditId: string }) {
  const t = useTranslations('audits');
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(countersignAction, IDLE as ActionState);
  return (
    <Card>
      <CardHeader title={t('countersign.title')} />
      <CardBody>
        <form method="post" onSubmit={onSubmit} className="space-y-3">
          <input type="hidden" name="auditId" value={auditId} />
          <p className="text-sm">{t('countersign.desc')}</p>
          <ConfirmButton variant="primary" resetKey={auditId} pending={pending} label={t('countersign.button')} confirmLabel={t('countersign.confirm')} cancelLabel={tc('cancel')} />
          <Result state={state} />
        </form>
      </CardBody>
    </Card>
  );
}

export function CancelAuditForm({ auditId }: { auditId: string }) {
  const t = useTranslations('audits.cancel');
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(cancelAuditAction, IDLE as ActionState);
  const fe = fieldErrors(state);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="auditId" value={auditId} />
      <Field label={t('reason')} htmlFor="cancel-reason" error={fe.reason}>
        <Textarea id="cancel-reason" name="reason" rows={2} />
      </Field>
      <ConfirmButton resetKey={auditId} pending={pending} label={t('button')} confirmLabel={t('confirm')} cancelLabel={tc('cancel')} />
      <Result state={state} hideFieldErrors />
    </form>
  );
}

const RESULT_TONE = { MATCH: 'ok', MISMATCH: 'danger', MISSING: 'danger', MOVED: 'warn' } as const;

export function AuditReport({ audit, population, moved }: {
  audit: AuditDetail; population: AuditPopulation | null; moved: (AuditMovedLot & { lastEventOn: string })[];
}) {
  const t = useTranslations('audits');
  const place = usePlaceText();
  const items = audit.items ?? [];
  return (
    <Card>
      <CardHeader title={t('report.title')} />
      <CardBody className="space-y-4">
        <ul className="divide-y divide-line rounded-lg border border-line">
          {items.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span>
                <span className="font-mono font-medium">{i.lotNo}</span>
                <span className="block text-xs text-muted">{i.locationName}</span>
              </span>
              <span className="flex items-center gap-2 text-sm tabular-nums">
                {i.differenceMg !== null && <span>{signedGrams(i.differenceMg)}</span>}
                {i.result ? <Badge tone={RESULT_TONE[i.result]}>{t(`results.${i.result}`)}</Badge> : <Badge>{t('results.NONE')}</Badge>}
                {i.countersigned && <Badge tone="navy">{t('report.countersigned')}</Badge>}
              </span>
            </li>
          ))}
        </ul>
        {moved.length > 0 && (
          <section aria-labelledby="audit-moved" className="space-y-2">
            <h3 id="audit-moved" className="text-sm font-semibold">{t('report.moved.title')}</h3>
            <ul className="divide-y divide-line rounded-lg border border-line" data-testid="audit-moved">
              {moved.map((m) => (
                <li key={m.itemId} className="px-3 py-2 text-sm">
                  <span className="font-mono font-medium">{m.lotNo}</span>
                  <span className="block text-xs text-muted">{t('report.moved.sampledIn', { name: m.sampledAt })}</span>
                  <span className="block">{t('report.moved.now', { place: place({ kind: m.toKind, locationName: m.toLocationName, branchCode: m.toBranchCode, staffName: m.toStaffName }), date: m.lastEventOn })}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <dl className="grid gap-2 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-muted">{t('report.inScope')}</dt><dd className="tabular-nums">{audit.lotsInScope}</dd>
          <dt className="text-muted">{t('report.sampled')}</dt><dd className="tabular-nums">{audit.sampleSize}</dd>
          <dt className="text-muted">{t('report.startedBy')}</dt><dd>{audit.startedByName ?? '—'}</dd>
          <dt className="text-muted">{t('report.countersignedBy')}</dt><dd>{audit.secondPersonName ?? '—'}</dd>
          <dt className="text-muted">{t('report.seedHash')}</dt><dd className="break-all font-mono text-xs">{audit.seedHash}</dd>
          <dt className="text-muted">{t('report.seed')}</dt><dd className="break-all font-mono text-xs" data-testid="audit-seed">{audit.seed ?? t('report.seedHidden')}</dd>
        </dl>
        {population && (
          <div className="space-y-2">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted">{t('report.rederived')}</span>
              <span data-testid="audit-rederived">
                <Badge tone={population.matches ? 'ok' : 'danger'}>{population.matches ? t('report.rederivedYes') : t('report.rederivedNo')}</Badge>
              </span>
            </p>
            <p className="text-xs text-muted">{t('report.seedHelp')}</p>
            <details className="rounded-lg border border-line">
              <summary className="flex min-h-11 cursor-pointer items-center px-3 text-sm font-medium">{t('report.population', { count: population.lots.length })}</summary>
              <ul className="divide-y divide-line border-t border-line" data-testid="audit-population">
                {population.lots.map((l) => (
                  <li key={l.lotId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span className="min-w-0">
                      <span className="font-mono font-medium">{l.lotNo}</span>
                      <span className="block text-xs text-muted">{l.locationName}</span>
                      <span className="block break-all font-mono text-xs text-muted">{l.lotId}</span>
                    </span>
                    <Badge tone={l.sampled ? 'navy' : 'neutral'}>{l.sampled ? t('report.inSample') : t('report.notInSample')}</Badge>
                  </li>
                ))}
              </ul>
            </details>
          </div>
        )}
        {(audit.status === 'COMPLETED' || audit.status === 'CANCELLED') && (
          <a href={`/custody/audits/${audit.id}/export`} className={buttonClass('secondary')} download>{t('report.export')}</a>
        )}
      </CardBody>
    </Card>
  );
}
