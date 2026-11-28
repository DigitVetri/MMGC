'use client';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatBps } from '@mmgc/domain';
import { Alert, Button, Field, Input, Select } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { decideRateAction, proposeRateAction } from './actions';

/** A change of 3% or more either way gets a warning to double-check the figure. */
const BIG_CHANGE_BPS = 300;

/** The change from the current approved rate, with a warning when it is big. Used after proposing and beside Approve. */
export function RateChange({ changeBps, forApprover = false }: { changeBps: number | null; forApprover?: boolean }) {
  const t = useTranslations('goldRates');
  if (changeBps === null) return <p className="text-sm text-muted">{t('noCurrentRate')}</p>;
  const big = Math.abs(changeBps) >= BIG_CHANGE_BPS;
  return (
    <Alert tone={big ? 'warn' : 'info'}>
      <span className="tabular-nums">{t('change', { pct: `${changeBps > 0 ? '+' : ''}${formatBps(changeBps)}` })}</span>
      {big && <> {t(forApprover ? 'bigChangeApprover' : 'bigChange')}</>}
    </Alert>
  );
}

export function ProposeRateForm({ today, purities }: { today: string; purities: { ppt: number; label: string }[] }) {
  const t = useTranslations('goldRates');
  const { state, pending, onSubmit } = useFormAction(proposeRateAction, IDLE as ActionState<{ changeBps: number | null }>);
  const formRef = useRef<HTMLFormElement>(null);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const change = state.status === 'ok' ? state.data?.changeBps ?? null : null;
  // Clear the figure after a successful proposal so it cannot be sent twice by accident.
  useEffect(() => {
    if (state.status === 'ok') formRef.current?.reset();
  }, [state]);
  return (
    <form ref={formRef} method="post" onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('rateDate')} htmlFor="gr-date" error={fe.rateDate}><Input id="gr-date" name="rateDate" type="date" defaultValue={today} required /></Field>
        <Field label={t('purity')} htmlFor="gr-purity" error={fe.purity}>
          <Select id="gr-purity" name="purity" defaultValue={purities[1]?.ppt ?? purities[0]?.ppt}>
            {purities.map((p) => <option key={p.ppt} value={p.ppt}>{p.label}</option>)}
          </Select>
        </Field>
        <Field label={t('rate')} htmlFor="gr-rate" error={fe.ratePaisePerGram}><Input id="gr-rate" name="rate" inputMode="decimal" required /></Field>
      </div>
      <Field label={t('note')} htmlFor="gr-note"><Input id="gr-note" name="note" /></Field>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && (
        <div className="space-y-2">
          <Alert tone="ok">{state.message}</Alert>
          {change !== null && <RateChange changeBps={change} />}
        </div>
      )}
      <SubmitButton pending={pending}>{t('submit')}</SubmitButton>
    </form>
  );
}

/**
 * Approve is a two-step confirm that names the purity and rate. Reject is a separate step that reveals the
 * reason box with its own submit, so pressing Enter in the reason box can only ever reject.
 */
export function DecideButtons({ id, purity, rate }: { id: string; purity: string; rate: string }) {
  const t = useTranslations('goldRates');
  const tc = useTranslations('common');
  const approve = useFormAction(decideRateAction, IDLE as ActionState);
  const reject = useFormAction(decideRateAction, IDLE as ActionState);
  const [rejecting, setRejecting] = useState(false);
  const error = approve.state.status === 'error' ? approve.state.message : reject.state.status === 'error' ? reject.state.message : null;
  return (
    <div className="space-y-2">
      {rejecting ? (
        <form method="post" onSubmit={reject.onSubmit} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="decision" value="REJECT" />
          <Input name="note" placeholder={t('rejectNote')} aria-label={t('rejectNote')} className="max-w-48" autoFocus />
          <Button type="submit" variant="danger" disabled={reject.pending} aria-busy={reject.pending}>{t('rejectConfirm')}</Button>
          <Button variant="ghost" onClick={() => setRejecting(false)}>{tc('cancel')}</Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <form method="post" onSubmit={approve.onSubmit} className="contents">
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="decision" value="APPROVE" />
            <ConfirmButton
              variant="primary" label={t('approve')} confirmLabel={t('approveConfirm', { purity, rate })}
              cancelLabel={tc('cancel')} resetKey={id} pending={approve.pending}
            />
          </form>
          <Button variant="secondary" onClick={() => setRejecting(true)}>{t('reject')}</Button>
        </div>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
    </div>
  );
}
