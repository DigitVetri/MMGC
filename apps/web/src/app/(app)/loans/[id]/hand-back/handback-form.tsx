'use client';
// Owner: 3b track C. Choose the witness (another person, who receives it on their own phone) and start the hand-back.
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input, Select } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { startHandbackAction } from './actions';

export function HandbackForm({ loanId, witnesses, needsPhotoReason = false }: { loanId: string; witnesses: { id: string; name: string }[]; needsPhotoReason?: boolean }) {
  const t = useTranslations('closing.handback');
  const [witness, setWitness] = useState('');
  const { state, pending, onSubmit, clientError } = useFormAction(startHandbackAction, IDLE as ActionState, {
    prepare: (fd) => {
      if (!witness) throw new Error(t('chooseWitness'));
      fd.set('witnessName', witnesses.find((w) => w.id === witness)?.name ?? '');
    },
  });
  if (state.status === 'ok') return <Alert tone="ok">{state.message}</Alert>;
  if (witnesses.length === 0) return <Alert tone="warn">{t('noWitness')}</Alert>;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4" aria-label={t('submit')}>
      <input type="hidden" name="loanId" value={loanId} />
      <Field label={t('witness')} htmlFor="hb-witness" hint={t('witnessHint')}>
        <Select id="hb-witness" name="witnessStaffId" value={witness} onChange={(e) => setWitness(e.target.value)} required>
          <option value="">{t('chooseWitness')}</option>
          {witnesses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </Select>
      </Field>
      <p className="text-xs text-muted">{t('whyOwnPhone')}</p>
      {needsPhotoReason && (
        <Field label={t('photoReason')} htmlFor="hb-photo-reason"><Input id="hb-photo-reason" name="photoReason" minLength={5} maxLength={500} required /></Field>
      )}
      {(clientError || state.status === 'error') && <Alert tone="danger">{clientError ?? (state.status === 'error' ? state.message : '')}</Alert>}
      <ConfirmButton variant="primary" pending={pending} label={t('submit')} confirmLabel={t('confirm')} cancelLabel={t('cancel')} />
    </form>
  );
}
