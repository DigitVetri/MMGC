'use client';
// Owner: 3a track B.
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { startAppraisalAction, takeAppraisalAction } from './actions';

export function StartAppraisalForm() {
  const t = useTranslations('appraisal');
  const { state, pending, onSubmit } = useFormAction(startAppraisalAction, IDLE as ActionState);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <Field label={t('start.cid')} htmlFor="ap-cid" hint={t('start.cidHint')} error={fe.customerId}>
        <Input id="ap-cid" name="customer" autoComplete="off" autoCapitalize="characters" required className="max-w-xs h-12 text-base" />
      </Field>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      <SubmitButton pending={pending}>{t('start.submit')}</SubmitButton>
    </form>
  );
}

/** Takes a waiting appraisal (the server action redirects to its workbench). */
export function TakeButton({ appraisalId, version, label, ariaLabel }: { appraisalId: string; version: number; label: string; ariaLabel?: string }) {
  const { state, pending, onSubmit } = useFormAction(takeAppraisalAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="inline-flex flex-col items-end gap-1">
      <input type="hidden" name="appraisalId" value={appraisalId} />
      <input type="hidden" name="expectedVersion" value={version} />
      <Button type="submit" size="sm" disabled={pending} aria-busy={pending} aria-label={ariaLabel}>{label}</Button>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
    </form>
  );
}
