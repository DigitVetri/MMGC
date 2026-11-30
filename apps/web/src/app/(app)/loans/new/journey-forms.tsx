'use client';
// Owner: 3a track F. Small forms of the journey: find the customer, ask for an appraisal, check again, cancel a request.
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Input, Textarea } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { appraiseMyselfAction, cancelGoldLoanAction, findCustomerAction, requestAppraisalAction } from './actions';

/** The CID goes in the POST body; the server answers with a redirect that carries only the customer's id. */
export function CustomerLookupForm() {
  const t = useTranslations('goldLoan');
  const { state, pending, onSubmit } = useFormAction(findCustomerAction, IDLE as ActionState);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3" role="search">
      <Field label={t('customer.cid')} htmlFor="journey-cid" hint={t('customer.cidHint')} error={fe.cid}>
        <Input id="journey-cid" name="cid" autoComplete="off" autoCapitalize="characters" required className="max-w-xs text-lg" />
      </Field>
      {state.status === 'error' && !fe.cid && <Alert tone="danger">{state.message}</Alert>}
      <SubmitButton pending={pending}>{t('customer.find')}</SubmitButton>
    </form>
  );
}

export function RequestAppraisalForm({ customerId, again }: { customerId: string; again: boolean }) {
  const t = useTranslations('goldLoan');
  const { state, pending, onSubmit } = useFormAction(requestAppraisalAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="customerId" value={customerId} />
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      <SubmitButton pending={pending} variant={again ? 'secondary' : 'primary'}>{t(again ? 'appraisal.requestAnother' : 'appraisal.request')}</SubmitButton>
    </form>
  );
}

/** For someone who may appraise too (an OH): start the appraisal now and open the workbench. */
export function AppraiseMyselfForm({ customerId }: { customerId: string }) {
  const t = useTranslations('goldLoan');
  const { state, pending, onSubmit } = useFormAction(appraiseMyselfAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="customerId" value={customerId} />
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      <SubmitButton pending={pending} variant="secondary">{t('appraisal.appraiseMyself')}</SubmitButton>
    </form>
  );
}

/** Re-reads the page (the appraiser may have finished); My actions also gets an item when the appraisal is done. */
export function CheckAgainButton() {
  const t = useTranslations('goldLoan');
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button variant="secondary" disabled={pending} aria-busy={pending} onClick={() => start(() => router.refresh())}>
      {t('appraisal.checkAgain')}
    </Button>
  );
}

export function CancelRequestForm({ requestId, expectedVersion }: { requestId: string; expectedVersion: number }) {
  const t = useTranslations('goldLoan');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const { state, pending, onSubmit } = useFormAction(cancelGoldLoanAction, IDLE as ActionState);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  if (!open) return <Button variant="secondary" onClick={() => setOpen(true)}>{t('status.cancel')}</Button>;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="expectedVersion" value={expectedVersion} />
      <Field label={t('status.cancelReason')} htmlFor="cancel-reason" error={fe.reason}>
        <Textarea id="cancel-reason" name="reason" required minLength={3} maxLength={500} />
      </Field>
      {state.status === 'error' && !fe.reason && <Alert tone="danger">{state.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <ConfirmButton pending={pending} label={t('status.cancelSubmit')} confirmLabel={t('status.cancelConfirm')} cancelLabel={tc('cancel')} />
        <Button variant="ghost" onClick={() => setOpen(false)}>{t('status.keep')}</Button>
      </div>
    </form>
  );
}
