'use client';
// Owner: 3b track C. The approved part release at the counter: new photos of the jewels kept (uploaded as they are
// taken, scaled down on the phone), the payment needed today, then one confirm — payment, lot change, jewels released.
import Link from 'next/link';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatINR } from '@mmgc/domain';
import { Alert, Field, Input, Select, buttonClass } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { useFormAction } from '@/components/use-form-action';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';
import { IDLE, type ActionState } from '@/lib/action-state';
import { ReceivingBankField, type BankOption } from '@/components/receiving-bank-field';
import { ProofField } from '../../../payments/_components/payment-form';
import { completePartReleaseAction } from './actions';

/** Scales a camera photo down to at most 1600 px (JPEG) before upload: small enough for any connection. */
async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((res) => canvas.toBlob((b) => res(b ?? file), 'image/jpeg', 0.85));
  } catch {
    return file;
  }
}

export function CompleteForm({ loanId, requestId, requiredPaise, canHandBack, banks = [] }: {
  loanId: string; requestId: string; requiredPaise: string; canHandBack: boolean; banks?: readonly BankOption[];
}) {
  const t = useTranslations('partRelease.complete');
  const [mode, setMode] = useState<'CASH' | 'UPI' | 'BANK'>('CASH');
  const [reference, setReference] = useState('');
  const [keys, setKeys] = useState<string[]>([]);
  const [photo, setPhoto] = useState<{ kind: 'idle' | 'uploading' } | { kind: 'error'; message: string }>({ kind: 'idle' });
  const needsPayment = requiredPaise !== '0';
  const { state, pending, onSubmit, clientError } = useFormAction(completePartReleaseAction, IDLE as ActionState, {
    prepare: (fd) => {
      if (keys.length === 0) throw new Error(t('needPhoto'));
      fd.set('input', JSON.stringify({
        requestId, expectedRequiredPaise: requiredPaise, referencePhotoKeys: keys,
        payment: needsPayment ? {
          mode, reference: mode === 'CASH' ? null : reference.trim() || null,
          proofDocumentId: mode === 'CASH' ? null : String(fd.get('proofDocumentId') ?? '') || null,
          receivingAccountId: mode === 'CASH' ? null : String(fd.get('receivingAccountId') ?? '') || null,
        } : null,
      }));
    },
  });
  const onPhotos = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])].slice(0, 8 - keys.length);
    for (const file of files) {
      setPhoto({ kind: 'uploading' });
      const body = new FormData();
      body.set('file', await shrink(file), 'photo.jpg');
      body.set('requestId', requestId);
      body.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
      try {
        const res = await fetch(`/loans/${loanId}/part-release/photo`, { method: 'POST', body, credentials: 'same-origin' });
        const j = (await res.json().catch(() => null)) as { ok?: boolean; key?: string; message?: string } | null;
        if (res.ok && j?.ok && j.key) { setKeys((k) => [...k, j.key!]); setPhoto({ kind: 'idle' }); } else setPhoto({ kind: 'error', message: j?.message ?? t('photoFailed') });
      } catch {
        setPhoto({ kind: 'error', message: t('photoFailed') });
      }
    }
    e.target.value = '';
  };
  if (state.status === 'ok') {
    return (
      <div className="space-y-3">
        <Alert tone="ok">{state.message}</Alert>
        {canHandBack && <Link href={`/loans/${loanId}/hand-back`} className={buttonClass('primary')}>{t('handBack')}</Link>}
      </div>
    );
  }
  const amount = formatINR(BigInt(requiredPaise), { paise: 'always' });
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4" aria-label={t('heading')}>
      <input type="hidden" name="loanId" value={loanId} />
      <div>
        {/* Final review P-M14: the hint and the error are described on the file input itself (Field's only child). */}
        <Field label={t('photos')} htmlFor="pr-photos" hint={t('photosHint')} error={photo.kind === 'error' ? photo.message : undefined}>
          <input
            id="pr-photos" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple disabled={keys.length >= 8} onChange={onPhotos}
            className="block min-h-11 w-full text-sm text-ink file:mr-3 file:min-h-11 file:rounded-lg file:border file:border-line file:bg-sunken file:px-3 file:text-ink"
          />
        </Field>
        {photo.kind === 'uploading' && <p className="mt-1 text-xs text-muted" role="status">{t('photoUploading')}</p>}
        {keys.length > 0 && <p className="mt-1 text-xs text-ok" role="status">{t('photosTaken', { count: keys.length })}</p>}
      </div>
      {needsPayment && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('mode')} htmlFor="pr-mode">
            <Select id="pr-mode" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              {(['CASH', 'UPI', 'BANK'] as const).map((m) => <option key={m} value={m}>{t(`modes.${m}`)}</option>)}
            </Select>
          </Field>
          {mode !== 'CASH' && (
            <Field label={t('reference')} htmlFor="pr-ref" hint={t('referenceHint')}>
              <Input id="pr-ref" value={reference} onChange={(e) => setReference(e.target.value)} autoComplete="off" required minLength={6} maxLength={40} />
            </Field>
          )}
          {mode !== 'CASH' && <ReceivingBankField id="pr-bank" banks={banks} />}
          {/* Final review m-C5: the UPI / bank proof travels with the payment, as on the payment form. */}
          {mode !== 'CASH' && <ProofField loanId={loanId} inputId="pr-proof" />}
        </div>
      )}
      {(clientError || state.status === 'error') && <Alert tone="danger">{clientError ?? (state.status === 'error' ? state.message : '')}</Alert>}
      <ConfirmButton
        variant="primary" pending={pending}
        label={needsPayment ? t('submit', { amount }) : t('submitNoPayment')} confirmLabel={t('confirm')} cancelLabel={t('cancel')}
      />
    </form>
  );
}
