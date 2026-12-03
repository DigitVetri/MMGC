'use client';
// Owner: Stage 5 track B. Client forms: the approver's per-line decision, a lender payout (prepare, with the paying
// account picked by Accounts), the transfer proof, check / cancel, lender confirmed, transfer failed, bank accounts.
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Field, Input, Select, Textarea } from '@mmgc/ui';
import { ActionForm, ConfirmForm } from '@/components/takeover-forms';
import { ConfirmButton } from '@/components/confirm-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';
import { Result } from '@/components/takeover-forms';
import {
  bankAccountUnavailableAction, cancelLenderPayoutAction, checkLenderPayoutAction, decideTakeoverAction, lenderConfirmedAction, prepareLenderPayoutAction,
  approveBackdateAction, overpayApprovalAction, transferFailedAction,
} from './actions';

export function DecideTakeover({ requestId, version, lines }: { requestId: string; version: number; lines: { id: string; label: string }[] }) {
  const t = useTranslations('takeoverPayouts.decide');
  const { state, pending, clientError, onSubmit } = useFormAction(decideTakeoverAction, IDLE as ActionState);
  const tc = useTranslations('common');
  const rk = `${requestId}:${version}`;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="expectedVersion" value={version} />
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('lines')}</legend>
        {lines.map((l) => (
          <div key={l.id} className="flex flex-wrap items-center gap-4 text-sm">
            <span className="min-w-48">{l.label}</span>
            <label className="flex min-h-11 items-center gap-2"><input type="radio" name={`line:${l.id}`} value="yes" defaultChecked /> {t('approve')}</label>
            <label className="flex min-h-11 items-center gap-2"><input type="radio" name={`line:${l.id}`} value="no" /> {t('reject')}</label>
          </div>
        ))}
      </fieldset>
      <p className="text-xs text-muted">{t('hint')}</p>
      <Field label={t('reason')} htmlFor={`dt-${requestId.slice(0, 8)}`}><Textarea id={`dt-${requestId.slice(0, 8)}`} name="reason" rows={2} maxLength={500} /></Field>
      <Result state={state} clientError={clientError} />
      <div className="flex flex-wrap gap-2">
        <ConfirmButton label={t('approveTakeover')} confirmLabel={t('approveConfirm')} cancelLabel={tc('cancel')} variant="primary" name="decision" value="APPROVE" resetKey={rk} pending={pending} />
        <ConfirmButton label={t('sendBack')} confirmLabel={t('sendBackConfirm')} cancelLabel={tc('cancel')} variant="secondary" name="decision" value="RETURN" resetKey={rk} pending={pending} />
        <ConfirmButton label={t('rejectTakeover')} confirmLabel={t('rejectConfirm')} cancelLabel={tc('cancel')} name="decision" value="REJECT" resetKey={rk} pending={pending} />
      </div>
    </form>
  );
}

export interface Opt { value: string; label: string }

export function PreparePayout({ takeoverId, lenderLoanId, amountRupees, modes, bankSources, cashSource, lenderAccounts }: {
  takeoverId: string; lenderLoanId: string; amountRupees: string; modes: string[]; bankSources: Opt[]; cashSource: Opt | null;
  lenderAccounts: (Opt & { kind: string })[];
}) {
  const t = useTranslations('takeoverPayouts.prepare');
  const [mode, setMode] = useState(modes[0] ?? 'BANK');
  const sources = mode === 'CASH' ? (cashSource ? [cashSource] : []) : bankSources;
  const accounts = lenderAccounts.filter((a) => a.kind === mode);
  const id = lenderLoanId.slice(0, 8);
  return (
    <ActionForm action={prepareLenderPayoutAction} hidden={{ takeoverId, lenderLoanId, mode }} submitLabel={t('submit')} className="grid gap-3 sm:grid-cols-2">
      {(fe) => (
        <>
          <Field label={t('mode')} htmlFor={`pm-${id}`} error={fe.mode}>
            <Select id={`pm-${id}`} value={mode} onChange={(e) => setMode(e.target.value)}>
              {modes.map((m) => <option key={m} value={m}>{t(`modes.${m}`)}</option>)}
            </Select>
          </Field>
          <Field label={t('source')} htmlFor={`ps-${id}`} hint={t('sourceHint')} error={fe.sourceAccountId}>
            <Select id={`ps-${id}`} name="sourceAccountId" required defaultValue="">
              <option value="" disabled>{t('choose')}</option>
              {sources.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </Select>
          </Field>
          {mode !== 'CASH' && (
            <Field label={t('lenderAccount')} htmlFor={`pa-${id}`} hint={accounts.length === 0 ? t('noAccount') : undefined} error={fe.lenderAccountId}>
              <Select id={`pa-${id}`} name="lenderAccountId" required defaultValue={accounts.length === 1 ? accounts[0]!.value : ''}>
                <option value="" disabled>{t('choose')}</option>
                {accounts.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
              </Select>
            </Field>
          )}
          <Field label={t('amount')} htmlFor={`pr-${id}`} hint={t('amountHint')} error={fe.amountRupees ?? fe.amountPaise}>
            <Input id={`pr-${id}`} name="amountRupees" inputMode="decimal" required defaultValue={amountRupees} className="tabular-nums" />
          </Field>
          {mode !== 'CASH' && (
            <Field label={t('reference')} htmlFor={`pu-${id}`} error={fe.reference}><Input id={`pu-${id}`} name="reference" required maxLength={64} autoComplete="off" /></Field>
          )}
          <Field label={t('paidOn')} htmlFor={`pd-${id}`} hint={t('paidOnHint')} error={fe.paidOn}><Input id={`pd-${id}`} name="paidOn" type="date" /></Field>
        </>
      )}
    </ActionForm>
  );
}

/** The preparer's transfer slip: uploaded and attached to the prepared payout in one keyed request. */
export function PayoutProof({ payoutId, version }: { payoutId: string; version: number }) {
  const t = useTranslations('takeoverPayouts.proof');
  const router = useRouter();
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | string>('idle');
  const onChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setState('busy');
    const body = new FormData();
    body.set('file', file, file.name); body.set('payoutId', payoutId); body.set('version', String(version)); body.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
    try {
      const res = await fetch('/takeovers/receipts?purpose=payoutProof', { method: 'POST', body, credentials: 'same-origin' });
      const j = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (res.ok && j?.ok) { setState('saved'); router.refresh(); } else setState(j?.message ?? t('failed'));
    } catch { setState(t('failed')); }
  };
  return (
    <Field label={t('label')} htmlFor={`pp-${payoutId.slice(0, 8)}`} hint={t('hint')} error={state !== 'idle' && state !== 'busy' && state !== 'saved' ? state : undefined}>
      <input id={`pp-${payoutId.slice(0, 8)}`} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" capture="environment" onChange={onChange}
        disabled={state === 'busy'} className="block min-h-11 text-sm" />
    </Field>
  );
}

export function CheckPayout({ takeoverId, payoutId, version }: { takeoverId: string; payoutId: string; version: number }) {
  const t = useTranslations('takeoverPayouts');
  return <ConfirmForm action={checkLenderPayoutAction} hidden={{ takeoverId, payoutId, version }} variant="primary" label={t('check')} confirmLabel={t('checkConfirm')} resetKey={version} />;
}
export function CancelPayout({ takeoverId, payoutId, version }: { takeoverId: string; payoutId: string; version: number }) {
  const t = useTranslations('takeoverPayouts');
  return (
    <ConfirmForm action={cancelLenderPayoutAction} hidden={{ takeoverId, payoutId, version }} label={t('cancel')} confirmLabel={t('cancelConfirm')} resetKey={version}>
      <Field label={t('reason')} htmlFor={`pc-${payoutId.slice(0, 8)}`}><Input id={`pc-${payoutId.slice(0, 8)}`} name="reason" minLength={3} maxLength={500} required /></Field>
    </ConfirmForm>
  );
}
export function LenderConfirmed({ takeoverId, lenderLoanId }: { takeoverId: string; lenderLoanId: string }) {
  const t = useTranslations('takeoverPayouts');
  return <ConfirmForm action={lenderConfirmedAction} hidden={{ takeoverId, lenderLoanId }} variant="primary" label={t('lenderConfirmed')} confirmLabel={t('lenderConfirmedConfirm')} resetKey={lenderLoanId} />;
}
/** SL 5#14: the lender's figure today is above what Accounts may pay — the raiser asks for its approval. */
export function OverpayApproval({ takeoverId, lenderLoanId }: { takeoverId: string; lenderLoanId: string }) {
  const t = useTranslations('takeoverPayouts.overpay');
  const id = lenderLoanId.slice(0, 8);
  return (
    <details className="text-sm">
      <summary className="min-h-11 cursor-pointer py-2">{t('open')}</summary>
      <ActionForm action={overpayApprovalAction} hidden={{ takeoverId, lenderLoanId }} submitLabel={t('submit')} className="grid gap-3 sm:grid-cols-2">
        {(fe) => (
          <>
            <Field label={t('figure')} htmlFor={`ov-f-${id}`} hint={t('figureHint')} error={fe.dayFigureRupees ?? fe.dayFigurePaise}><Input id={`ov-f-${id}`} name="dayFigureRupees" inputMode="decimal" required /></Field>
            <Field label={t('reason')} htmlFor={`ov-r-${id}`} error={fe.reason}><Input id={`ov-r-${id}`} name="reason" minLength={3} maxLength={500} required /></Field>
          </>
        )}
      </ActionForm>
    </details>
  );
}

export function ApproveBackdate({ takeoverId, payoutId, version }: { takeoverId: string; payoutId: string; version: number }) {
  const t = useTranslations('takeoverPayouts');
  return <ConfirmForm action={approveBackdateAction} hidden={{ takeoverId, payoutId, version: String(version) }} label={t('backdate.approve')} confirmLabel={t('backdate.approveYes')} resetKey={payoutId} />;
}

export function TransferFailed({ takeoverId, payoutId }: { takeoverId: string; payoutId: string }) {
  const t = useTranslations('takeoverPayouts');
  return (
    <ConfirmForm action={transferFailedAction} hidden={{ takeoverId, payoutId }} label={t('failed')} confirmLabel={t('failedConfirm')} resetKey={payoutId}>
      <Field label={t('reason')} htmlFor={`pf-${payoutId.slice(0, 8)}`}><Input id={`pf-${payoutId.slice(0, 8)}`} name="reason" minLength={3} maxLength={500} required /></Field>
    </ConfirmForm>
  );
}
export function BankAccountToggle({ accountId, unavailable }: { accountId: string; unavailable: boolean }) {
  const t = useTranslations('takeoverPayouts.bank');
  return unavailable
    ? <ConfirmForm action={bankAccountUnavailableAction} hidden={{ accountId, unavailable: 'false' }} variant="primary" label={t('makeAvailable')} confirmLabel={t('yes')} resetKey={accountId} />
    : (
      <ConfirmForm action={bankAccountUnavailableAction} hidden={{ accountId, unavailable: 'true' }} label={t('markUnavailable')} confirmLabel={t('yes')} resetKey={accountId}>
        <Field label={t('reason')} htmlFor={`ba-${accountId.slice(0, 8)}`}><Input id={`ba-${accountId.slice(0, 8)}`} name="reason" minLength={3} maxLength={500} required /></Field>
      </ConfirmForm>
    );
}
