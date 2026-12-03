'use client';
// Owner: 3b track B. Enter the amount → the server works out the figures (one derivation: the engine's topUpEligibility)
// → the person sends exactly those figures for approval (a change in the dues since makes the server refuse).
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { formatBps, formatINR, parseRupees } from '@mmgc/domain';
import { Alert, Field, Input, Money, buttonClass } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { checkTopUpAction, sendTopUpAction, type TopUpCheck } from './actions';

export function TopUpForm({ loanId, maxPaise, resubmit, initialAmountPaise }: {
  loanId: string;
  maxPaise: string;
  resubmit: { requestId: string; version: number } | null;
  initialAmountPaise: string | null;
}) {
  const t = useTranslations('topUp');
  const [amount, setAmount] = useState(initialAmountPaise ? formatINR(BigInt(initialAmountPaise), { symbol: false }) : '');
  const check = useFormAction(checkTopUpAction, IDLE as ActionState<TopUpCheck>, {
    prepare: (fd) => {
      let p: bigint;
      try { p = parseRupees(amount); } catch { throw new Error(t('form.enterAmount')); }
      if (p <= 0n) throw new Error(t('form.enterAmount'));
      fd.set('amountPaise', p.toString());
    },
  });
  const send = useFormAction(sendTopUpAction, IDLE as ActionState<{ requestId: string; ref: string }>);
  const quoted = check.state.status === 'ok' ? check.state.data! : null;
  let current: string | null = null;
  try { current = parseRupees(amount).toString(); } catch { current = null; }
  const fresh = quoted && quoted.amountPaise === current ? quoted : null;
  const checkError = check.clientError ?? (check.state.status === 'error' ? check.state.message : null);
  const sendError = send.clientError ?? (send.state.status === 'error' ? send.state.message : null);
  if (send.state.status === 'ok') {
    return (
      <div className="space-y-3" role="status">
        <Alert tone="ok">{send.state.message}</Alert>
        <Link href={`/loans/${loanId}`} className={buttonClass('secondary')}>{t('backToLoan')}</Link>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <form method="post" onSubmit={check.onSubmit} className="flex flex-wrap items-end gap-3" aria-label={t('form.check')}>
        <input type="hidden" name="loanId" value={loanId} />
        <Field label={t('form.amount')} htmlFor="topup-amount" hint={t('form.amountHint', { max: formatINR(BigInt(maxPaise)) })}>
          <Input id="topup-amount" name="amount" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} className="w-48 tabular-nums" />
        </Field>
        <SubmitButton variant="secondary" pending={check.pending} pendingText={t('form.checking')}>{t('form.check')}</SubmitButton>
      </form>
      {checkError && <Alert tone="danger">{checkError}</Alert>}
      {fresh && (
        <section aria-label={t('form.check')} className="space-y-3 rounded-xl border border-line bg-surface p-4" data-testid="topup-check">
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="text-muted">{t('form.deducted')}</dt><dd className="tabular-nums"><Money paise={(BigInt(fresh.settleInterestPaise) + BigInt(fresh.settlePenalPaise)).toString()} display="always" /></dd></div>
            <div><dt className="text-muted">{t('form.net')}</dt><dd className="text-lg font-semibold tabular-nums"><Money paise={fresh.netPayoutPaise} display="always" /></dd></div>
            <div><dt className="text-muted">{t('form.newPrincipal')}</dt><dd className="tabular-nums"><Money paise={fresh.newPrincipalPaise} display="always" /></dd></div>
            <div><dt className="text-muted">{t('form.ltvAfter')}</dt><dd className="tabular-nums">{fresh.ltvAfterBps === null ? '—' : formatBps(fresh.ltvAfterBps)}</dd></div>
          </dl>
          {!fresh.eligible && (
            <Alert tone="warn">{fresh.reasons.map((r) => t.has(`reasons.${r}`) ? t(`reasons.${r}`) : r).join(' ')}</Alert>
          )}
          {fresh.eligible && (
            <form method="post" onSubmit={send.onSubmit} className="space-y-3">
              <input type="hidden" name="loanId" value={loanId} />
              <input type="hidden" name="amountPaise" value={fresh.amountPaise} />
              <input type="hidden" name="expectedNetPayoutPaise" value={fresh.netPayoutPaise} />
              {resubmit && <input type="hidden" name="requestId" value={resubmit.requestId} />}
              {resubmit && <input type="hidden" name="expectedVersion" value={resubmit.version} />}
              {sendError && <Alert tone="danger">{sendError}</Alert>}
              <SubmitButton pending={send.pending} pendingText={t('form.sending')}>{resubmit ? t('form.resend') : t('form.send')}</SubmitButton>
            </form>
          )}
        </section>
      )}
      {!fresh && !checkError && <p className="text-sm text-muted">{t('form.checkFirst')}</p>}
    </div>
  );
}
