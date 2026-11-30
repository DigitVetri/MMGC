'use client';
// Stage 2 final review I7: clear the flags an existing (e.g. imported) customer carries — a verified Aadhaar QR clears
// "Aadhaar not verified"; Compliance clears "imported, not checked" after review.
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Textarea } from '@mmgc/ui';
import { AadhaarQrScanner } from '@/components/aadhaar/aadhaar-qr-scanner';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import type { AadhaarQrReviewKind, VerifyAadhaarQrResult } from '@mmgc/kyc';
import { clearImportedUncheckedAction, closeAadhaarQrReviewAction, confirmAadhaarQrAction, verifyAadhaarQrAction } from './actions';

/**
 * Scan (camera or photo) → the server verifies the signed QR against this customer's record. N1: a QR that matches by
 * name only, or whose details match another customer, waits for Compliance; `canConfirm` (customers.review) then shows
 * Compliance the reasoned "Confirm identity" for the same QR.
 */
export function VerifyAadhaarQr({ customerId, canConfirm = false }: { customerId: string; canConfirm?: boolean }) {
  const t = useTranslations('customers.verifyQr');
  const [open, setOpen] = useState(false);
  const [qrText, setQrText] = useState<string | null>(null);
  const { state, pending, onSubmit } = useFormAction(verifyAadhaarQrAction, IDLE as ActionState<VerifyAadhaarQrResult>);
  const confirm = useFormAction(confirmAadhaarQrAction, IDLE as ActionState<VerifyAadhaarQrResult>);
  const r = confirm.state.status === 'ok' ? confirm.state.data : state.status === 'ok' ? state.data : undefined;
  if (r?.status === 'VERIFIED') {
    return <Alert tone="ok">{r.photoStored ? t('verifiedWithPhoto') : t('verified')}</Alert>;
  }
  const confirmErrors = confirm.state.status === 'error' ? confirm.state.fieldErrors ?? {} : {};
  if (!open) return <Button variant="secondary" onClick={() => setOpen(true)}>{t('open')}</Button>;
  return (
    <div className="space-y-3 rounded-lg border border-line p-3">
      <p className="text-sm text-muted">{t('hint')}</p>
      {qrText === null ? (
        <AadhaarQrScanner onResult={(res) => { if (res.ok) setQrText(res.qrText); }} />
      ) : (
        <form method="post" onSubmit={onSubmit} className="space-y-3">
          <input type="hidden" name="customerId" value={customerId} />
          <input type="hidden" name="qrText" value={qrText} />
          <p className="text-sm text-ink">{t('read')}</p>
          <div className="flex flex-wrap gap-2">
            <SubmitButton pending={pending}>{t('verify')}</SubmitButton>
            <Button variant="ghost" onClick={() => setQrText(null)}>{t('scanAgain')}</Button>
          </div>
        </form>
      )}
      {r?.status === 'MISMATCH' && (
        <Alert tone="warn">{t('mismatch', { fields: r.mismatches.map((m) => t(`fields.${m}`)).join(', ') })}</Alert>
      )}
      {r?.status === 'NEEDS_REVIEW' && <Alert tone="warn">{t(`needsReview.${r.reason}`)}</Alert>}
      {r?.status === 'NEEDS_REVIEW' && canConfirm && qrText !== null && (
        <form method="post" onSubmit={confirm.onSubmit} className="space-y-3">
          <input type="hidden" name="customerId" value={customerId} />
          <input type="hidden" name="qrText" value={qrText} />
          <Field label={t('confirmReason')} htmlFor={`qr-confirm-${customerId}`} hint={t('confirmHint')} error={confirmErrors.reason}>
            <Textarea id={`qr-confirm-${customerId}`} name="reason" required minLength={5} maxLength={300} />
          </Field>
          {confirm.state.status === 'error' && !confirmErrors.reason && <Alert tone="danger">{confirm.state.message}</Alert>}
          <SubmitButton pending={confirm.pending}>{t('confirm')}</SubmitButton>
        </form>
      )}
      {r?.status === 'NOT_VERIFIED' && <Alert tone="warn">{t(`notVerified.${r.reason}`)}</Alert>}
      {r?.status === 'UNREADABLE' && <Alert tone="warn">{t('unreadable')}</Alert>}
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      <Button variant="ghost" onClick={() => { setOpen(false); setQrText(null); }}>{t('close')}</Button>
    </div>
  );
}

/** Compliance: "Mark as checked" for an imported customer, with what was checked. */
export function ClearImportedUnchecked({ customerId, flagged }: { customerId: string; flagged: boolean }) {
  const t = useTranslations('customers.review');
  const [open, setOpen] = useState(false);
  const { state, pending, onSubmit } = useFormAction(clearImportedUncheckedAction, IDLE as ActionState);
  if (state.status === 'ok') return <Alert tone="ok">{state.message}</Alert>;
  if (!flagged) return <p className="text-sm text-muted">{t('alreadyChecked')}</p>;
  if (!open) return <Button variant="secondary" onClick={() => setOpen(true)}>{t('open')}</Button>;
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3 rounded-lg border border-line p-3">
      <input type="hidden" name="customerId" value={customerId} />
      <Field label={t('reason')} htmlFor={`review-reason-${customerId}`} hint={t('reasonHint')} error={fe.reason}>
        <Textarea id={`review-reason-${customerId}`} name="reason" required minLength={5} maxLength={300} />
      </Field>
      {state.status === 'error' && !fe.reason && <Alert tone="danger">{state.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <SubmitButton pending={pending}>{t('confirm')}</SubmitButton>
        <Button variant="ghost" onClick={() => setOpen(false)}>{t('cancel')}</Button>
      </div>
    </form>
  );
}

/** m11, Compliance: the open QR checks for this customer, closed after review with what was checked. */
export function CloseAadhaarQrReview({ customerId, open: openKinds }: { customerId: string; open: readonly AadhaarQrReviewKind[] }) {
  const t = useTranslations('customers.qrReview');
  const [open, setOpen] = useState(false);
  const { state, pending, onSubmit } = useFormAction(closeAadhaarQrReviewAction, IDLE as ActionState);
  if (state.status === 'ok') return <Alert tone="ok">{state.message}</Alert>;
  if (openKinds.length === 0) return null;
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <div className="space-y-3 rounded-lg border border-line p-3">
      <p className="text-sm font-medium text-ink">{t('title')}</p>
      <ul className="list-disc pl-5 text-sm text-ink">{openKinds.map((k) => <li key={k}>{t(`kinds.${k.slice(k.indexOf('.') + 1)}`)}</li>)}</ul>
      {!open ? (
        <Button variant="secondary" onClick={() => setOpen(true)}>{t('open')}</Button>
      ) : (
        <form method="post" onSubmit={onSubmit} className="space-y-3">
          <input type="hidden" name="customerId" value={customerId} />
          <Field label={t('reason')} htmlFor={`qr-review-reason-${customerId}`} hint={t('reasonHint')} error={fe.reason}>
            <Textarea id={`qr-review-reason-${customerId}`} name="reason" required minLength={5} maxLength={300} />
          </Field>
          {state.status === 'error' && !fe.reason && <Alert tone="danger">{state.message}</Alert>}
          <div className="flex flex-wrap gap-2">
            <SubmitButton pending={pending}>{t('confirm')}</SubmitButton>
            <Button variant="ghost" onClick={() => setOpen(false)}>{t('cancel')}</Button>
          </div>
        </form>
      )}
    </div>
  );
}
