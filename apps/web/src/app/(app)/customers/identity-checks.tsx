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
import type { VerifyAadhaarQrResult } from '@mmgc/kyc';
import { clearImportedUncheckedAction, verifyAadhaarQrAction } from './actions';

/** Scan (camera or photo) → the server verifies the signed QR against this customer's record. */
export function VerifyAadhaarQr({ customerId }: { customerId: string }) {
  const t = useTranslations('customers.verifyQr');
  const [open, setOpen] = useState(false);
  const [qrText, setQrText] = useState<string | null>(null);
  const { state, pending, onSubmit } = useFormAction(verifyAadhaarQrAction, IDLE as ActionState<VerifyAadhaarQrResult>);
  const r = state.status === 'ok' ? state.data : undefined;
  if (r?.status === 'VERIFIED') {
    return <Alert tone="ok">{r.photoStored ? t('verifiedWithPhoto') : t('verified')}</Alert>;
  }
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
