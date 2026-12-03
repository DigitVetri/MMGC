'use client';
// Stage 6 · F: the "Ask for a waiver" form (interest and / or penal, a reason, a note — required for "Other").
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Input, Select, Textarea } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { requestWaiverAction } from './waiver-actions';

export function WaiverForm({ loanId, reasons, items }: { loanId: string; reasons: readonly string[]; items: readonly string[] }) {
  const t = useTranslations('waivers');
  const { state, pending, clientError, onSubmit } = useFormAction(requestWaiverAction, IDLE as ActionState);
  const [reason, setReason] = useState('');
  const err = (k: string) => (state.status === 'error' ? state.fieldErrors?.[k] : undefined);
  if (state.status === 'ok') return <Alert tone="ok">{state.message}</Alert>;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="loanId" value={loanId} />
      <div className="flex flex-wrap gap-3">
        {items.includes('INTEREST') && (
          <Field label={t('interest')} htmlFor={`wv-i-${loanId}`} error={err('interest') ?? err('interestPaise')}>
            <Input id={`wv-i-${loanId}`} name="interest" inputMode="decimal" autoComplete="off" className="w-40" />
          </Field>
        )}
        {items.includes('PENAL') && (
          <Field label={t('penal')} htmlFor={`wv-p-${loanId}`} error={err('penal')}>
            <Input id={`wv-p-${loanId}`} name="penal" inputMode="decimal" autoComplete="off" className="w-40" />
          </Field>
        )}
      </div>
      <Field label={t('reason')} htmlFor={`wv-r-${loanId}`}>
        <Select id={`wv-r-${loanId}`} name="reason" value={reason} onChange={(e) => setReason(e.target.value)} required>
          <option value="" disabled>{t('choose')}</option>
          {reasons.map((r) => <option key={r} value={r}>{t(`reasons.${r}`)}</option>)}
        </Select>
      </Field>
      <Field label={reason === 'OTHER' ? t('noteRequired') : t('note')} htmlFor={`wv-n-${loanId}`} error={err('note')}>
        <Textarea id={`wv-n-${loanId}`} name="note" rows={2} maxLength={500} required={reason === 'OTHER'} />
      </Field>
      {(clientError || state.status === 'error') && <Alert tone="danger">{clientError ?? (state.status === 'error' ? state.message : '')}</Alert>}
      <Button type="submit" disabled={pending}>{t('ask')}</Button>
    </form>
  );
}
