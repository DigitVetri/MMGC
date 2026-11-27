'use client';
import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { formatBps } from '@mmgc/domain';
import { Alert, Button, Field, Input, Select } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { decideRateAction, proposeRateAction } from './actions';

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
          {change !== null && (
            <Alert tone={Math.abs(change) >= 300 ? 'warn' : 'info'}>
              {t('change', { pct: `${change > 0 ? '+' : ''}${formatBps(change)}` })}
              {Math.abs(change) >= 300 && <> {t('bigChange')}</>}
            </Alert>
          )}
        </div>
      )}
      <SubmitButton pending={pending}>{t('submit')}</SubmitButton>
    </form>
  );
}

export function DecideButtons({ id }: { id: string }) {
  const t = useTranslations('goldRates');
  const { state, pending, onSubmit } = useFormAction(decideRateAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="id" value={id} />
      <Input name="note" placeholder={t('rejectNote')} aria-label={t('rejectNote')} className="max-w-48" />
      <Button type="submit" name="decision" value="APPROVE" disabled={pending} aria-busy={pending}>{t('approve')}</Button>
      <Button type="submit" name="decision" value="REJECT" variant="secondary" disabled={pending}>{t('reject')}</Button>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
    </form>
  );
}
