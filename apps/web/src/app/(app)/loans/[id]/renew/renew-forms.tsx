'use client';
// Owner: 3b track B. Choose the new loan's scheme (the figures are the server's: the engine's renewalRequirement per
// allowed scheme) and send it for approval; then, once approved, take the payment and renew in one step.
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { formatBps } from '@mmgc/domain';
import { Alert, Field, Input, Money, Textarea, buttonClass } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { completeRenewalAction, sendRenewalAction } from './actions';
import { ReceivingBankField, type BankOption } from '@/components/receiving-bank-field';

export interface SchemeOptionView {
  key: string;
  code: string;
  name: string;
  schemeVersion: number;
  ok: boolean;
  reasons: string[];
  eligiblePaise: string;
  interestToPayPaise: string;
  penalToPayPaise: string;
  principalReductionPaise: string;
  requiredPaymentPaise: string;
  carriedPrincipalPaise: string;
  ltvAfterBps: number | null;
}

export function RenewalRequestForm({ loanId, options, resubmit }: {
  loanId: string;
  options: SchemeOptionView[];
  resubmit: { requestId: string; version: number } | null;
}) {
  const t = useTranslations('renewal');
  const [chosen, setChosen] = useState('');
  const { state, pending, clientError, onSubmit } = useFormAction(sendRenewalAction, IDLE as ActionState<{ requestId: string; ref: string }>, {
    prepare: () => { if (!chosen) throw new Error(t('form.chooseScheme')); },
  });
  if (state.status === 'ok') {
    return (
      <div className="space-y-3" role="status">
        <Alert tone="ok">{state.message}</Alert>
        <Link href={`/loans/${loanId}`} className={buttonClass('secondary')}>{t('backToLoan')}</Link>
      </div>
    );
  }
  const error = clientError ?? (state.status === 'error' ? state.message : null);
  const reason = (r: string) => (t.has(`reasons.${r}`) ? t(`reasons.${r}` as 'reasons.LOAN_CLOSED') : t('reasons.other'));
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="loanId" value={loanId} />
      {resubmit && <input type="hidden" name="requestId" value={resubmit.requestId} />}
      {resubmit && <input type="hidden" name="expectedVersion" value={resubmit.version} />}
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-ink">{t('schemes.legend')}</legend>
        {options.length === 0 && <Alert tone="warn">{t('schemes.none')}</Alert>}
        {options.map((o) => (
          <div key={o.key} className="rounded-xl border border-line bg-surface p-4">
            <input type="hidden" name={`payment:${o.key}`} value={o.requiredPaymentPaise} />
            <label className="flex min-h-11 items-start gap-2 sm:min-h-0">
              <input type="radio" name="scheme" value={o.key} disabled={!o.ok} checked={chosen === o.key} onChange={() => setChosen(o.key)} className="mt-1 size-4 accent-[var(--color-navy)]" />
              <span className="font-medium">{o.code} · {o.name} (v{o.schemeVersion})</span>
            </label>
            {o.ok ? (
              <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-3">
                <div><dt className="text-muted">{t('schemes.eligible')}</dt><dd className="tabular-nums"><Money paise={o.eligiblePaise} display="always" /></dd></div>
                <div><dt className="text-muted">{t('schemes.interest')}</dt><dd className="tabular-nums"><Money paise={o.interestToPayPaise} display="always" /></dd></div>
                <div><dt className="text-muted">{t('schemes.penal')}</dt><dd className="tabular-nums"><Money paise={o.penalToPayPaise} display="always" /></dd></div>
                <div><dt className="text-muted">{t('schemes.principal')}</dt><dd className="tabular-nums"><Money paise={o.principalReductionPaise} display="always" /></dd></div>
                <div><dt className="text-muted">{t('schemes.payment')}</dt><dd className="font-semibold tabular-nums"><Money paise={o.requiredPaymentPaise} display="always" /></dd></div>
                <div><dt className="text-muted">{t('schemes.carried')}</dt><dd className="font-semibold tabular-nums"><Money paise={o.carriedPrincipalPaise} display="always" /></dd></div>
                <div><dt className="text-muted">{t('schemes.ltv')}</dt><dd className="tabular-nums">{o.ltvAfterBps === null ? '—' : formatBps(o.ltvAfterBps)}</dd></div>
              </dl>
            ) : (
              <p className="mt-2 text-sm text-muted">{t('schemes.refused', { reasons: o.reasons.map(reason).join('; ') })}</p>
            )}
          </div>
        ))}
      </fieldset>
      <Field label={t('form.reason')} htmlFor="renewal-reason">
        <Textarea id="renewal-reason" name="schemeChoiceReason" rows={2} maxLength={500} />
      </Field>
      {error && <Alert tone="danger">{error}</Alert>}
      {options.some((o) => o.ok) && <SubmitButton pending={pending} pendingText={t('form.sending')}>{resubmit ? t('form.resend') : t('form.send')}</SubmitButton>}
    </form>
  );
}

export function RenewalCounterForm({ requestId, paymentPaise, banks = [] }: { requestId: string; paymentPaise: string; banks?: readonly BankOption[] }) {
  const t = useTranslations('renewal.counter');
  const [mode, setMode] = useState<'CASH' | 'UPI' | 'BANK' | ''>('');
  const { state, pending, clientError, onSubmit } = useFormAction(completeRenewalAction, IDLE as ActionState<{ newLoanId: string; newSubHead: string }>);
  if (state.status === 'ok') {
    return (
      <div className="space-y-3" role="status">
        <Alert tone="ok">{state.message}</Alert>
        <Link href={`/loans/${state.data!.newLoanId}`} className={buttonClass()}>{t('openNew')}</Link>
      </div>
    );
  }
  const error = clientError ?? (state.status === 'error' ? state.message : null);
  const nothing = paymentPaise === '0';
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="expectedPaymentPaise" value={paymentPaise} />
      {!nothing && (
        <>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-ink">{t('mode')}</legend>
            {(['CASH', 'UPI', 'BANK'] as const).map((m) => (
              <label key={m} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
                <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} className="size-4 accent-[var(--color-navy)]" />
                <span>{t(`modes.${m}`)}</span>
              </label>
            ))}
          </fieldset>
          {mode && mode !== 'CASH' && (
            <Field label={t('reference')} htmlFor="renewal-reference" hint={t('referenceHint')}>
              <Input id="renewal-reference" name="reference" autoComplete="off" required minLength={6} maxLength={40} className="max-w-xs" />
            </Field>
          )}
          {mode && mode !== 'CASH' && <ReceivingBankField id="renewal-bank" banks={banks} />}
        </>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      <ConfirmButton
        label={nothing ? t('completeNothing') : t('complete')} confirmLabel={t('completeConfirm')} cancelLabel={t('cancel')} variant="primary"
        pending={pending}
      />
    </form>
  );
}
