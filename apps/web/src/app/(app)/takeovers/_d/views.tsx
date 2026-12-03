'use client';
// Owner: Stage 5 track D. Client forms of the funding section.
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';
import { Field, Input, Select } from '@mmgc/ui';
import { ActionForm } from '@/components/takeover-forms';
import { commitmentAction, decideLateAction, deliveryAction, refundExcessAction, repaymentAction, startFundingAction } from './actions';

export interface Opt { value: string; label: string }
const Pick = ({ id, name, opts, choose }: { id: string; name: string; opts: Opt[]; choose: string }) => (
  <Select id={id} name={name} required defaultValue=""><option value="" disabled>{choose}</option>{opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select>
);

export function StartFunding({ takeoverId, lenders, today }: { takeoverId: string; lenders: Opt[]; today: string }) {
  const t = useTranslations('takeoverFunding.form');
  return (
    <ActionForm action={startFundingAction} hidden={{ takeoverId }} submitLabel={t('start')} className="grid gap-3 sm:grid-cols-3">
      {(fe) => (
        <>
          <Field label={t('newLender')} htmlFor="d-lender" error={fe.newLenderId}><Pick id="d-lender" name="newLenderId" opts={lenders} choose={t('choose')} /></Field>
          <Field label={t('expected')} htmlFor="d-exp" error={fe.expectedPaise ?? fe.expected}><Input id="d-exp" name="expected" inputMode="decimal" required /></Field>
          <Field label={t('expectedOn')} htmlFor="d-on" error={fe.expectedOn}><Input id="d-on" name="expectedOn" type="date" min={today} required /></Field>
        </>
      )}
    </ActionForm>
  );
}

export function Commitment({ takeoverId, fundingId, docs }: { takeoverId: string; fundingId: string; docs: Opt[] }) {
  const t = useTranslations('takeoverFunding.form');
  return (
    <ActionForm action={commitmentAction} hidden={{ takeoverId, fundingId }} submitLabel={t('fileCommitment')}>
      {(fe) => <Field label={t('commitmentDoc')} htmlFor="d-doc" hint={t('commitmentHint')} error={fe.documentId}><Pick id="d-doc" name="documentId" opts={docs} choose={t('choose')} /></Field>}
    </ActionForm>
  );
}

export function Repayment({ takeoverId, fundingId, banks, docs, today }: { takeoverId: string; fundingId: string; banks: Opt[]; docs: Opt[]; today: string }) {
  const t = useTranslations('takeoverFunding.form');
  return (
    <ActionForm action={repaymentAction} hidden={{ takeoverId, fundingId }} submitLabel={t('record')} className="grid gap-3 sm:grid-cols-3">
      {(fe) => (
        <>
          <Field label={t('amount')} htmlFor="d-amt" error={fe.amountPaise ?? fe.amount}><Input id="d-amt" name="amount" inputMode="decimal" required /></Field>
          <Field label={t('mode')} htmlFor="d-mode"><Select id="d-mode" name="mode" defaultValue="BANK"><option value="BANK">{t('bank')}</option><option value="UPI">UPI</option></Select></Field>
          <Field label="UTR" htmlFor="d-utr" error={fe.utr}><Input id="d-utr" name="utr" required minLength={6} maxLength={64} /></Field>
          <Field label={t('intoBank')} htmlFor="d-bank" error={fe.bankAccountId}><Pick id="d-bank" name="bankAccountId" opts={banks} choose={t('choose')} /></Field>
          <Field label={t('proof')} htmlFor="d-proof" hint={t('proofHint')} error={fe.proofDocumentId}><Pick id="d-proof" name="proofDocumentId" opts={docs} choose={t('choose')} /></Field>
          <Field label={t('date')} htmlFor="d-date" error={fe.businessDate}><Input id="d-date" name="businessDate" type="date" max={today} defaultValue={today} required /></Field>
        </>
      )}
    </ActionForm>
  );
}

export function Delivery({ takeoverId, fundingId, receivers }: { takeoverId: string; fundingId: string; receivers: Opt[] }) {
  const t = useTranslations('takeoverFunding.form');
  return (
    <ActionForm action={deliveryAction} hidden={{ takeoverId, fundingId }} submitLabel={t('deliver')}>
      {(fe) => <Field label={t('receiver')} htmlFor="d-rcv" hint={t('receiverHint')} error={fe.receiverStaffId}><Pick id="d-rcv" name="receiverStaffId" opts={receivers} choose={t('choose')} /></Field>}
    </ActionForm>
  );
}

export function RefundExcess({ takeoverId, fundingId, amount }: { takeoverId: string; fundingId: string; amount: string }) {
  const t = useTranslations('takeoverFunding.form');
  return <ActionForm action={refundExcessAction} hidden={{ takeoverId, fundingId }} submitLabel={t('refundExcess', { amount })}>{() => <p className="text-sm text-muted">{t('refundExcessHint')}</p>}</ActionForm>;
}

export function DecideLate({ takeoverId, fundingId }: { takeoverId: string; fundingId: string }) {
  const t = useTranslations('takeoverFunding.form');
  return (
    <ActionForm action={decideLateAction} hidden={{ takeoverId, fundingId }} submitLabel={t('decide')} className="grid gap-3 sm:grid-cols-2">
      {(fe) => (
        <>
          <Field label={t('lateAction')} htmlFor="d-late" error={fe.action}>
            <Select id="d-late" name="action" required defaultValue=""><option value="" disabled>{t('choose')}</option>
              {(['CONVERT_TO_GOLD_LOAN', 'CUSTOMER_REPAYS', 'RECOVERY'] as const).map((a) => <option key={a} value={a}>{t(`late.${a}`)}</option>)}
            </Select>
          </Field>
          <Field label={t('note')} htmlFor="d-note" error={fe.note}><Input id="d-note" name="note" required minLength={3} /></Field>
        </>
      )}
    </ActionForm>
  );
}

/** The new lender's transfer slip: stored as the customer's payment proof, then chosen in the repayment form. */
export function UploadFundingProof({ fundingId }: { fundingId: string }) {
  const t = useTranslations('takeoverFunding.form');
  const router = useRouter();
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const onChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    if (!file) return;
    const body = new FormData();
    body.set('file', file); body.set('fundingId', fundingId); body.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
    setState({ busy: true, error: null });
    const res = await fetch('/takeovers/receipts?purpose=fundingProof', { method: 'POST', body }).then((r) => r.json()).catch(() => ({ ok: false, message: t('uploadFailed') }));
    setState({ busy: false, error: res.ok ? null : res.message });
    if (res.ok) router.refresh();
  };
  return (
    <Field label={t('uploadProof')} htmlFor="d-up" error={state.error ?? undefined}>
      <Input id="d-up" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" disabled={state.busy} onChange={onChange} />
    </Field>
  );
}
