'use client';
// Owner: Stage 4 track A. The custody forms (phone-first): start a hand-over, receive it (big scale weight, camera, live
// difference, two-step confirm), cancel it, flag a lot, verify (designate / weigh), propose and decide an unfreeze.
// Every form posts with useFormAction (idempotency key per mount) and confirms with the two-step ConfirmButton; the
// main action sits at the bottom, in thumb reach, on phones.
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { StartOptions } from '@mmgc/custody';
import { Alert, Field, Input, Select, Textarea } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import {
  cancelHandoverAction, decideUnfreezeAction, designateVerificationAction, flagLotAction, proposeUnfreezeAction, receiveHandoverAction,
  startHandoverAction, weighForVerificationAction,
} from './actions';
import { GeoField, type RunnerLocationRule } from './geo-field';
import { PhotoCapture } from './photo-capture';
import { WeightField } from './weight-field';

type Action = (p: ActionState, fd: FormData) => Promise<ActionState>;

/** The error of a submit: the message and any field messages, once each. */
function FormError({ state, clientError }: { state: ActionState; clientError: string | null }) {
  if (clientError) return <Alert tone="danger">{clientError}</Alert>;
  if (state.status !== 'error') return null;
  const all = [state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => m && a.indexOf(m) === i);
  return <Alert tone="danger">{all.join(' ')}</Alert>;
}

/** The main action of a phone screen: stuck to the bottom (thumb reach) below 640 px, inline above. */
function ActionBar({ children }: { children: ReactNode }) {
  return (
    <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-2 border-t border-line bg-surface px-4 py-3 sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0">
      {children}
    </div>
  );
}

function useCustodyForm(action: Action, prepare?: (fd: FormData) => void) {
  return useFormAction(action, IDLE as ActionState, prepare ? { prepare } : {});
}

// ---------------------------------------------------------------- start

export function StartHandoverForm({ options, scopeId, roleLabels }: { options: StartOptions; scopeId: string; roleLabels: Record<string, string> }) {
  const t = useTranslations('custody.start');
  const tc = useTranslations('common');
  const frozen = options.lot.frozen;
  // The giver photos' scope becomes the new hand-over's id: fixed for the life of this form (a page refresh must not split it).
  const [scope] = useState(scopeId);
  const [toKind, setToKind] = useState<'LOCATION' | 'STAFF'>(frozen || options.locations.length === 0 ? 'STAFF' : 'LOCATION');
  const [locationId, setLocationId] = useState('');
  const [receiver, setReceiver] = useState('');
  const [staffId, setStaffId] = useState(frozen ? options.lot.designatedOhId ?? '' : '');
  const { state, pending, clientError, onSubmit } = useCustodyForm(startHandoverAction, (fd) => {
    fd.set('toKind', toKind);
    if (toKind === 'LOCATION') {
      if (!locationId) throw new Error(t('errors.choosePlace'));
      if (!receiver) throw new Error(t('errors.chooseReceiver'));
      fd.set('locationId', locationId);
      if (receiver.startsWith('role:')) { fd.set('role', receiver.slice(5)); fd.delete('staffId'); } else { fd.set('staffId', receiver.slice(6)); fd.delete('role'); }
    } else {
      if (!staffId) throw new Error(t('errors.choosePerson'));
      fd.set('staffId', staffId);
    }
  });
  const people = useMemo(() => (frozen ? options.people.filter((p) => p.id === options.lot.designatedOhId) : options.people), [frozen, options]);
  const atPlace = locationId ? options.people.filter((p) => (options.receiversAt[locationId] ?? []).includes(p.id)) : [];
  const gps = Boolean(options.gpsRequiredFor[toKind]);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-5">
      <input type="hidden" name="lotId" value={options.lot.id} />
      <input type="hidden" name="purpose" value={options.purposes[0]} />
      {frozen ? (
        <Alert tone="warn">{t('verificationOnly', { name: options.lot.designatedOhName ?? '' })}</Alert>
      ) : (
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium text-ink">{t('to')}</legend>
          {(['LOCATION', 'STAFF'] as const).filter((k) => k === 'STAFF' || options.locations.length > 0).map((k) => (
            <label key={k} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="radio" name="toKindChoice" value={k} checked={toKind === k} onChange={() => setToKind(k)} className="size-4" />
              {k === 'LOCATION' ? t('toPlace') : t('toPerson')}
            </label>
          ))}
        </fieldset>
      )}
      {toKind === 'LOCATION' ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('place')} htmlFor="ho-location">
            <Select id="ho-location" value={locationId} onChange={(e) => { setLocationId(e.target.value); setReceiver(''); }}>
              <option value="">{t('choosePlace')}</option>
              {options.locations.map((l) => <option key={l.id} value={l.id}>{l.branchCode} · {l.name}</option>)}
            </Select>
          </Field>
          <Field label={t('receiverAtPlace')} htmlFor="ho-receiver">
            <Select id="ho-receiver" value={receiver} onChange={(e) => setReceiver(e.target.value)} disabled={!locationId}>
              <option value="">{t('choosePerson')}</option>
              {atPlace.map((p) => <option key={p.id} value={`staff:${p.id}`}>{t('named', { name: p.name })}</option>)}
              {options.roles.map((r) => <option key={r} value={`role:${r}`}>{t('anyone', { role: roleLabels[r] ?? r })}</option>)}
            </Select>
          </Field>
        </div>
      ) : (
        <Field label={t('person')} htmlFor="ho-person">
          <Select id="ho-person" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">{t('choosePerson')}</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.roles.map((r) => roleLabels[r] ?? r).join(', ')}</option>)}
          </Select>
        </Field>
      )}
      <PhotoCapture lotId={options.lot.id} scopeId={scope} name="giverPhotoKeys" label={t('giverPhotos')} hint={t('giverPhotosHint')} />
      <GeoField key={toKind} required={gps} rule={options.runnerLocationRule} />
      <FormError state={state} clientError={clientError} />
      <ActionBar>
        <ConfirmButton label={t('submit')} confirmLabel={t('confirm')} cancelLabel={tc('cancel')} variant="primary" pending={pending} />
      </ActionBar>
    </form>
  );
}

// ---------------------------------------------------------------- receive / cancel

export function ReceiveForm({ handoverId, lotId, referenceGrossMg, toleranceMg, gpsRequired, rule }: {
  handoverId: string;
  lotId: string;
  referenceGrossMg: number;
  toleranceMg: number;
  gpsRequired: boolean;
  rule: RunnerLocationRule;
}) {
  const t = useTranslations('custody.receive');
  const tc = useTranslations('common');
  const [mismatch, setMismatch] = useState(false);
  const { state, pending, clientError, onSubmit } = useCustodyForm(receiveHandoverAction);
  const fieldErrors = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-5">
      <input type="hidden" name="handoverId" value={handoverId} />
      <input type="hidden" name="lotId" value={lotId} />
      <WeightField name="weighedGrossGrams" label={t('weight')} hint={t('weightHint')} referenceGrossMg={referenceGrossMg} toleranceMg={toleranceMg}
        error={fieldErrors.weighedGrossGrams} />
      <PhotoCapture lotId={lotId} scopeId={handoverId} label={t('photos')} hint={t('photosHint')} />
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" name="photoMismatch" checked={mismatch} onChange={(e) => setMismatch(e.target.checked)} className="size-4" />
        {t('mismatch')}
      </label>
      {mismatch && (
        <Field label={t('mismatchNote')} htmlFor="rcv-note" error={fieldErrors.photoMismatchNote}>
          <Textarea id="rcv-note" name="photoMismatchNote" maxLength={500} />
        </Field>
      )}
      <GeoField required={gpsRequired} rule={rule} />
      <FormError state={state} clientError={clientError} />
      <ActionBar>
        <ConfirmButton label={t('submit')} confirmLabel={t('confirm')} cancelLabel={tc('cancel')} variant="primary" pending={pending} />
      </ActionBar>
    </form>
  );
}

export function CancelHandoverForm({ handoverId, lotId }: { handoverId: string; lotId: string }) {
  const t = useTranslations('custody.receive');
  const tc = useTranslations('common');
  const { state, pending, clientError, onSubmit } = useCustodyForm(cancelHandoverAction);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="handoverId" value={handoverId} />
      <input type="hidden" name="lotId" value={lotId} />
      <Field label={t('cancelReason')} htmlFor="ho-cancel-reason">
        <Input id="ho-cancel-reason" name="reason" maxLength={500} />
      </Field>
      <FormError state={state} clientError={clientError} />
      <ConfirmButton label={t('cancel')} confirmLabel={t('cancelConfirm')} cancelLabel={tc('cancel')} pending={pending} />
    </form>
  );
}

// ---------------------------------------------------------------- flag

export function FlagLotForm({ lotId }: { lotId: string }) {
  const t = useTranslations('custody.lot');
  const tc = useTranslations('common');
  const { state, pending, clientError, onSubmit } = useCustodyForm(flagLotAction);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="lotId" value={lotId} />
      <Field label={t('flagNote')} htmlFor="flag-note">
        <Textarea id="flag-note" name="note" maxLength={500} />
      </Field>
      <PhotoCapture lotId={lotId} scopeId={lotId} label={t('flagPhotos')} />
      <FormError state={state} clientError={clientError} />
      <ConfirmButton label={t('flag')} confirmLabel={t('flagConfirm')} cancelLabel={tc('cancel')} pending={pending} />
    </form>
  );
}

// ---------------------------------------------------------------- verification and unfreeze

export function DesignateForm({ freezeId }: { freezeId: string }) {
  const t = useTranslations('custody.freeze');
  const { state, pending, clientError, onSubmit } = useCustodyForm(designateVerificationAction);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="freezeId" value={freezeId} />
      <FormError state={state} clientError={clientError} />
      <SubmitButton pending={pending}>{t('designate')}</SubmitButton>
    </form>
  );
}

export function WeighForVerificationForm({ freezeId, lotId, referenceGrossMg, toleranceMg }: {
  freezeId: string; lotId: string; referenceGrossMg: number; toleranceMg: number;
}) {
  const t = useTranslations('custody.freeze');
  const tr = useTranslations('custody.receive');
  const tc = useTranslations('common');
  const { state, pending, clientError, onSubmit } = useCustodyForm(weighForVerificationAction);
  const fieldErrors = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-5">
      <input type="hidden" name="freezeId" value={freezeId} />
      <WeightField name="weighedGrossGrams" label={tr('weight')} hint={tr('weightHint')} referenceGrossMg={referenceGrossMg} toleranceMg={toleranceMg}
        error={fieldErrors.weighedGrossGrams} />
      <PhotoCapture lotId={lotId} scopeId={freezeId} label={tr('photos')} hint={tr('photosHint')} />
      <FormError state={state} clientError={clientError} />
      <ActionBar>
        <ConfirmButton label={t('weigh')} confirmLabel={t('weighConfirm')} cancelLabel={tc('cancel')} variant="primary" pending={pending} />
      </ActionBar>
    </form>
  );
}

export function ProposeUnfreezeForm({ freezeId, lotId, verificationEventId, allowCorrection }: {
  freezeId: string; lotId: string; verificationEventId: string; allowCorrection: boolean;
}) {
  const t = useTranslations('custody.freeze');
  const tc = useTranslations('common');
  const [correct, setCorrect] = useState(false);
  const { state, pending, clientError, onSubmit } = useCustodyForm(proposeUnfreezeAction);
  const fieldErrors = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-5">
      <input type="hidden" name="freezeId" value={freezeId} />
      <input type="hidden" name="verificationEventId" value={verificationEventId} />
      <Field label={t('investigationNote')} htmlFor="unf-note" hint={t('investigationHint')} error={fieldErrors.investigationNote}>
        <Textarea id="unf-note" name="investigationNote" maxLength={2000} />
      </Field>
      {allowCorrection && (
        <div className="space-y-4">
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" name="correct" checked={correct} onChange={(e) => setCorrect(e.target.checked)} className="size-4" />
            {t('correct')}
          </label>
          <p className="text-xs text-muted">{t('correctHint')}</p>
          {correct && (
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('correctGross')} htmlFor="unf-gross">
                  <Input id="unf-gross" name="correctGross" inputMode="decimal" autoComplete="off" className="tabular-nums" />
                </Field>
                <Field label={t('correctNet')} htmlFor="unf-net">
                  <Input id="unf-net" name="correctNet" inputMode="decimal" autoComplete="off" className="tabular-nums" />
                </Field>
              </div>
              <PhotoCapture lotId={lotId} scopeId={freezeId} name="correctPhotoKeys" label={t('correctPhotos')} />
              <Field label={t('correctReason')} htmlFor="unf-reason">
                <Textarea id="unf-reason" name="correctReason" maxLength={500} />
              </Field>
            </div>
          )}
        </div>
      )}
      <FormError state={state} clientError={clientError} />
      <ActionBar>
        <ConfirmButton label={t('propose')} confirmLabel={t('proposeConfirm')} cancelLabel={tc('cancel')} variant="primary" pending={pending} />
      </ActionBar>
    </form>
  );
}

export function DecideUnfreezeForm({ freezeId, requestId, canApprove }: { freezeId: string; requestId: string; canApprove: boolean }) {
  const t = useTranslations('custody.freeze');
  const tc = useTranslations('common');
  const { state, pending, clientError, onSubmit } = useCustodyForm(decideUnfreezeAction);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="freezeId" value={freezeId} />
      <input type="hidden" name="requestId" value={requestId} />
      <Field label={t('decideNote')} htmlFor="dec-note" hint={t('decideNoteHint')}>
        <Textarea id="dec-note" name="note" maxLength={1000} />
      </Field>
      <FormError state={state} clientError={clientError} />
      <ActionBar>
        {canApprove && (
          <ConfirmButton label={t('approve')} confirmLabel={t('approveConfirm')} cancelLabel={tc('cancel')} variant="primary" name="decision" value="APPROVE"
            pending={pending} resetKey={requestId} />
        )}
        <ConfirmButton label={t('reject')} confirmLabel={t('rejectConfirm')} cancelLabel={tc('cancel')} name="decision" value="REJECT" pending={pending}
          resetKey={requestId} />
      </ActionBar>
    </form>
  );
}
