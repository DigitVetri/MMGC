'use client';
// Owner: 3b track C. Take the payment of exactly today's amount and close (two-step confirm; useFormAction with a key).
import Link from 'next/link';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input, Select, buttonClass } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { ReceivingBankField, type BankOption } from '@/components/receiving-bank-field';
import { ProofField } from '../../../payments/_components/payment-form';
import { closeLoanAction } from './actions';

export function CloseForm({ loanId, subHead, totalPaise, totalText, canHandBack, banks = [] }: {
  loanId: string; subHead: string; totalPaise: string; totalText: string; canHandBack: boolean; banks?: readonly BankOption[];
}) {
  const t = useTranslations('closing');
  const [mode, setMode] = useState<'CASH' | 'UPI' | 'BANK'>('CASH');
  const { state, pending, onSubmit } = useFormAction(closeLoanAction, IDLE as ActionState);
  if (state.status === 'ok') {
    return (
      <div className="space-y-3">
        <Alert tone="ok">{state.message}</Alert>
        <div className="flex flex-wrap gap-2">
          {canHandBack && (
            <Link href={`/loans/${loanId}/hand-back`} className={buttonClass('primary')}>{t('done.handBack')}</Link>
          )}
          <Link href={`/loans/${loanId}`} className={buttonClass('secondary')}>{t('done.backToLoan')}</Link>
        </div>
      </div>
    );
  }
  const nothing = totalPaise === '0';
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4" aria-label={t('form.heading')}>
      <input type="hidden" name="loanId" value={loanId} />
      <input type="hidden" name="subHead" value={subHead} />
      <input type="hidden" name="expectedTotalPaise" value={totalPaise} />
      {nothing ? <p className="text-sm text-muted">{t('form.nothingToPay')}</p> : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('form.mode')} htmlFor="close-mode">
            <Select id="close-mode" name="mode" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              {(['CASH', 'UPI', 'BANK'] as const).map((m) => <option key={m} value={m}>{t(`form.modes.${m}`)}</option>)}
            </Select>
          </Field>
          {mode !== 'CASH' && (
            <Field label={t('form.reference')} htmlFor="close-ref" hint={t('form.referenceHint')}>
              <Input id="close-ref" name="reference" autoComplete="off" required minLength={6} maxLength={40} />
            </Field>
          )}
          {mode !== 'CASH' && <ReceivingBankField id="close-bank" banks={banks} />}
          {/* Final review m-C5: the UPI / bank proof travels with the closing payment, as on the payment form. */}
          {mode !== 'CASH' && <ProofField loanId={loanId} inputId="close-proof" />}
        </div>
      )}
      {nothing && <input type="hidden" name="mode" value="CASH" />}
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      <ConfirmButton
        variant="primary" pending={pending}
        label={nothing ? t('form.closeNoPayment') : t('form.submit', { amount: totalText })}
        confirmLabel={t('form.confirm')} cancelLabel={t('form.cancel')}
      />
    </form>
  );
}
