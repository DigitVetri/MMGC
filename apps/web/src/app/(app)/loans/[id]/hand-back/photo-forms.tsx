'use client';
// Stage 10 · D: take the photos for the check; an OH reviews a held check.
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Input, Select } from '@mmgc/ui';
import { ActionForm } from '../../../funding/forms';
import { reviewPhotoCheckAction } from './actions';

export function PhotoCheckForm({ loanId }: { loanId: string }) {
  const t = useTranslations('ai.photos');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const res = await fetch(`/loans/${loanId}/hand-back/photo-check`, { method: 'POST', body: new FormData(e.currentTarget), credentials: 'same-origin' });
      const j = (await res.json()) as { ok: boolean; message?: string };
      if (!j.ok) setError(j.message ?? t('failed')); else router.refresh();
    } catch { setError(t('failed')); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={send} className="space-y-3" aria-label={t('check')}>
      <Field label={t('photos')} htmlFor="pc-files" hint={t('photosHint')}>
        <Input id="pc-files" name="file" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple required />
      </Field>
      {error && <Alert tone="danger">{error}</Alert>}
      <Button type="submit" disabled={busy}>{busy ? t('checking') : t('check')}</Button>
    </form>
  );
}

export function ReviewPhotoCheckForm({ checkId }: { checkId: string }) {
  const t = useTranslations('ai.photos');
  return (
    <ActionForm action={reviewPhotoCheckAction} hidden={{ checkId }} submit={t('review')}>
      <Field label={t('decision')} htmlFor={`pr-d-${checkId}`}>
        <Select id={`pr-d-${checkId}`} name="decision" required defaultValue=""><option value="" disabled>—</option><option value="CLEAR">{t('clear')}</option><option value="REFUSE">{t('refuse')}</option></Select>
      </Field>
      <Field label={t('reviewReason')} htmlFor={`pr-r-${checkId}`}><Input id={`pr-r-${checkId}`} name="reason" minLength={5} required /></Field>
    </ActionForm>
  );
}
