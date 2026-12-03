'use client';
// H (3b integration): close an EMI loan early at the counter — today's foreclosure quote paid in full (A's payment as a
// settlement), the loan closed (C), in one keyed action (track E's forecloseEmiLoan). There was no screen for it.
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input, Select } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { ReceivingBankField, type BankOption } from '@/components/receiving-bank-field';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { forecloseEmiAction } from './emi-actions';

export function EmiForecloseForm({ loanId, subHead, totalPaise, totalText, banks }: {
  loanId: string; subHead: string; totalPaise: string; totalText: string; banks: readonly BankOption[];
}) {
  const t = useTranslations('emi.foreclosure');
  const [mode, setMode] = useState<'CASH' | 'UPI' | 'BANK'>('CASH');
  const { state, pending, onSubmit } = useFormAction(forecloseEmiAction, IDLE as ActionState);
  if (state.status === 'ok') return <Alert tone="ok">{state.message}</Alert>;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3" aria-label={t('payTitle')}>
      <input type="hidden" name="loanId" value={loanId} />
      {/* M2 m-E2: the loan number for the "closed early" message. */}
      <input type="hidden" name="subHead" value={subHead} />
      <input type="hidden" name="expectedTotalPaise" value={totalPaise} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('mode')} htmlFor="fc-mode">
          <Select id="fc-mode" name="mode" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            {(['CASH', 'UPI', 'BANK'] as const).map((m) => <option key={m} value={m}>{t(`modes.${m}`)}</option>)}
          </Select>
        </Field>
        {mode !== 'CASH' && (
          <Field label={t('reference')} htmlFor="fc-ref" hint={t('referenceHint')}>
            <Input id="fc-ref" name="reference" autoComplete="off" required minLength={6} maxLength={40} />
          </Field>
        )}
        {mode !== 'CASH' && <ReceivingBankField id="fc-bank" banks={banks} />}
      </div>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      <ConfirmButton variant="primary" pending={pending} label={t('submit', { amount: totalText })} confirmLabel={t('confirm')} cancelLabel={t('cancel')} />
    </form>
  );
}
