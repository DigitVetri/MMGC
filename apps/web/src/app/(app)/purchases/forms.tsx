'use client';
// Owner: 3b track D. The gold-purchase forms (each a POST with its idempotency key via useFormAction; two-step buttons for
// what cannot be undone). The signed-form photo goes to a route handler (files up to 10 MB).
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input, Textarea } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';
import {
  cancelPurchaseAction, confirmConsentAction, findPurchaseCustomerAction, prepareConsentFormAction, startPurchaseAction, submitPurchaseAction,
} from './actions';

const errorOf = (s: ActionState) => (s.status === 'error' ? s.message : null);

/** The CID goes in the POST body; the server answers with a redirect that carries only the customer's id. */
export function PurchaseCustomerForm() {
  const t = useTranslations('purchase.new');
  const { state, pending, onSubmit } = useFormAction(findPurchaseCustomerAction, IDLE as ActionState);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3" role="search">
      <Field label={t('cid')} htmlFor="purchase-cid" hint={t('cidHint')} error={fe.cid}>
        <Input id="purchase-cid" name="cid" autoComplete="off" autoCapitalize="characters" required className="max-w-xs text-lg" />
      </Field>
      {state.status === 'error' && !fe.cid && <Alert tone="danger">{state.message}</Alert>}
      <SubmitButton pending={pending}>{t('find')}</SubmitButton>
    </form>
  );
}

export function StartPurchaseForm({ customerId, source, sourceId }: { customerId: string; source: 'FRESH_APPRAISAL' | 'LOAN_LOT'; sourceId: string }) {
  const t = useTranslations('purchase.new');
  const { state, pending, onSubmit } = useFormAction(startPurchaseAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="customerId" value={customerId} />
      <input type="hidden" name="source" value={source} />
      <input type="hidden" name={source === 'LOAN_LOT' ? 'loanId' : 'appraisalId'} value={sourceId} />
      <p className="text-sm text-muted">{t('startHint')}</p>
      {errorOf(state) && <Alert tone="danger">{errorOf(state)}</Alert>}
      <SubmitButton pending={pending}>{t('start')}</SubmitButton>
    </form>
  );
}

export function PrepareConsentFormButton({ purchaseId }: { purchaseId: string }) {
  const t = useTranslations('purchase.detail');
  const { state, pending, onSubmit } = useFormAction(prepareConsentFormAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="purchaseId" value={purchaseId} />
      {errorOf(state) && <Alert tone="danger">{errorOf(state)}</Alert>}
      <SubmitButton pending={pending} variant="secondary">{t('prepareForm')}</SubmitButton>
    </form>
  );
}

type Upload = { status: 'idle' } | { status: 'uploading' } | { status: 'error'; message: string };

/** The photo of the signed form: uploaded and recorded in one keyed request; the page then reloads. */
export function ConsentUploadForm({ purchaseId, version, replace }: { purchaseId: string; version: number; replace: boolean }) {
  const t = useTranslations('purchase.consent');
  const router = useRouter();
  const [up, setUp] = useState<Upload>({ status: 'idle' });
  const key = useRef<string>(newIdempotencyKey());
  const onSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const file = (e.currentTarget.elements.namedItem('file') as HTMLInputElement | null)?.files?.[0];
    if (!file) { setUp({ status: 'error', message: t('uploadFailed') }); return; }
    if (file.size > 10 * 1024 * 1024) { setUp({ status: 'error', message: t('tooLarge') }); return; }
    setUp({ status: 'uploading' });
    const fd = new FormData();
    fd.set('file', file);
    fd.set('expectedVersion', String(version));
    fd.set(IDEMPOTENCY_FIELD, key.current);
    try {
      const res = await fetch(`/purchases/${encodeURIComponent(purchaseId)}/consent`, { method: 'POST', body: fd, credentials: 'same-origin' });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (res.ok && body?.ok) {
        key.current = newIdempotencyKey();
        setUp({ status: 'idle' });
        router.refresh();
      } else setUp({ status: 'error', message: body?.message ?? t('uploadFailed') });
    } catch {
      setUp({ status: 'error', message: t('uploadFailed') });
    }
  };
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <Field label={replace ? t('replace') : t('upload')} htmlFor="consent-file" hint={t('uploadHint')} error={up.status === 'error' ? up.message : undefined}>
        <input
          id="consent-file" name="file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" capture="environment" required
          className="block min-h-11 w-full text-sm text-ink file:mr-3 file:min-h-11 file:rounded-lg file:border file:border-line file:bg-sunken file:px-3 file:text-ink"
        />
      </Field>
      <SubmitButton pending={up.status === 'uploading'} variant={replace ? 'secondary' : 'primary'}>{t('uploadButton')}</SubmitButton>
    </form>
  );
}

function VersionedForm({
  action, purchaseId, version, children,
}: { action: typeof confirmConsentAction; purchaseId: string; version: number; children: (pending: boolean) => React.ReactNode }) {
  const { state, pending, onSubmit } = useFormAction(action, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="purchaseId" value={purchaseId} />
      <input type="hidden" name="expectedVersion" value={version} />
      {children(pending)}
      {errorOf(state) && <Alert tone="danger">{errorOf(state)}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
    </form>
  );
}

export function ConfirmConsentForm({ purchaseId, version }: { purchaseId: string; version: number }) {
  const t = useTranslations('purchase.consent');
  const tc = useTranslations('common');
  return (
    <VersionedForm action={confirmConsentAction} purchaseId={purchaseId} version={version}>
      {(pending) => <ConfirmButton label={t('confirm')} confirmLabel={t('confirmNow')} cancelLabel={tc('cancel')} variant="primary" pending={pending} resetKey={version} />}
    </VersionedForm>
  );
}

export function SubmitPurchaseForm({ purchaseId, version }: { purchaseId: string; version: number }) {
  const t = useTranslations('purchase.submit');
  const tc = useTranslations('common');
  return (
    <VersionedForm action={submitPurchaseAction} purchaseId={purchaseId} version={version}>
      {(pending) => <ConfirmButton label={t('button')} confirmLabel={t('confirm')} cancelLabel={tc('cancel')} variant="primary" pending={pending} resetKey={version} />}
    </VersionedForm>
  );
}

export function CancelPurchaseForm({ purchaseId, version }: { purchaseId: string; version: number }) {
  const t = useTranslations('purchase.cancel');
  const tc = useTranslations('common');
  return (
    <VersionedForm action={cancelPurchaseAction} purchaseId={purchaseId} version={version}>
      {(pending) => (
        <>
          <Field label={t('reason')} htmlFor="purchase-cancel-reason">
            <Textarea id="purchase-cancel-reason" name="reason" required minLength={3} maxLength={500} rows={2} />
          </Field>
          <ConfirmButton label={t('button')} confirmLabel={t('confirm')} cancelLabel={tc('cancel')} pending={pending} resetKey={version} />
        </>
      )}
    </VersionedForm>
  );
}
