'use client';
// Stage 7 · B: pledge forms. Photos (receipt, release slip) go up through /funding/files?for=pledge; their keys travel with
// the form. Hand-overs carry the phone's location (the shared custody GeoField).
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Field, Input, Select, Textarea } from '@mmgc/ui';
import type { PledgeReceiptSuggestion } from '@mmgc/funding';
import { GeoField, type RunnerLocationRule } from '../custody/_components/geo-field';
import { ActionForm, UploadField } from './forms';
import {
  acceptPledgeGapAction, applyPledgeApprovalAction, applyPledgeReleaseAction, cancelPledgeAction, confirmPledgeMoneyAction, confirmPledgeReceiptAction,
  confirmPledgeReleasePaymentAction, dismissRecommendationAction, proposePledgeAction, readPledgeReceiptAction, recordPledgeReceiptAction, recordPledgeReleasePaymentAction, requestPledgeReleaseAction,
  startPledgeCollectionAction, startPledgeDeliveryAction,
  confirmPledgeInterestAction, confirmPledgeRenewalAction, decideMarginCallAction, recordInstitutionNoticeAction, recordPledgeInterestAction, recordPledgeRenewalAction,
  resolvePledgeNoticeAction, setPledgeDuePlanAction,
  applyPledgePartReleaseAction, approvePledgeComplaintLetterAction, cancelPledgeChangeAction, confirmPartReleasePaymentAction, raisePledgeComplaintAction,
  recordPartReleasePaymentAction, requestPledgeAmountChangeAction, requestPledgePartReleaseAction, resolvePledgeComplaintAction, sendPledgeComplaintAction,
  confirmPledgeOpeningAction, registerPledgeOpeningAction, rejectPledgeOpeningAction, signOffPledgeOpeningAction, signPledgeOpeningDifferencesAction,
} from './pledge-actions';

type Opt = { id: string; label: string };
const Reason = ({ id, label }: { id: string; label: string }) => (
  <Field label={label} htmlFor={id}><Textarea id={id} name="reason" rows={2} minLength={3} maxLength={500} required /></Field>
);
const Pick = ({ id, name, label, options, value = '' }: { id: string; name: string; label: string; options: Opt[]; value?: string }) => (
  <Field label={label} htmlFor={id}>
    <Select id={id} name={name} required defaultValue={value}>
      <option value="" disabled>—</option>
      {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
    </Select>
  </Field>
);

export interface PledgePrefill { memberId: string; institutionBranchId: string; lotIds: string[]; amountRupees: string; tenureDays: number }

export function ProposePledgeForm({ members, institutionBranches, lots, prefill }: {
  members: Opt[]; institutionBranches: (Opt & { tenures: number[] })[]; lots: (Opt & { branch: string })[];
  /** Stage 7 · C: a plan chosen on the optimiser opens the form filled in (the Banker still checks and proposes). */
  prefill?: PledgePrefill | null;
}) {
  const t = useTranslations('funding.pledge');
  const [ib, setIb] = useState(prefill?.institutionBranchId ?? '');
  const tenures = institutionBranches.find((x) => x.id === ib)?.tenures ?? [];
  return (
    <ActionForm action={proposePledgeAction} hidden={{}} submit={t('propose')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Pick id="pp-member" name="memberId" label={t('member')} options={members} value={prefill?.memberId} />
        <Field label={t('institution')} htmlFor="pp-ib">
          <Select id="pp-ib" name="institutionBranchId" required value={ib} onChange={(e) => setIb(e.target.value)}>
            <option value="" disabled>—</option>
            {institutionBranches.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </Select>
        </Field>
      </div>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium text-ink">{t('lots')}</legend>
        <div className="max-h-72 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
          {lots.map((l) => (
            <label key={l.id} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" name="lotId" value={l.id} defaultChecked={prefill?.lotIds.includes(l.id)} className="size-5" /> {l.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('amount')} htmlFor="pp-amount"><Input id="pp-amount" name="amount" inputMode="decimal" required defaultValue={prefill?.amountRupees} /></Field>
        <Field label={t('tenure')} htmlFor="pp-tenure">
          <Select id="pp-tenure" name="tenureDays" required defaultValue={prefill ? String(prefill.tenureDays) : ''}>
            <option value="" disabled>—</option>
            {tenures.map((d) => <option key={d} value={d}>{d}</option>)}
          </Select>
        </Field>
        <Field label={t('rateOverride')} htmlFor="pp-rate"><Input id="pp-rate" name="ratePct" inputMode="decimal" /></Field>
      </div>
      <Field label={t('rateReason')} htmlFor="pp-reason"><Textarea id="pp-reason" name="rateReason" rows={2} maxLength={500} /></Field>
    </ActionForm>
  );
}

export function ApplyApprovalForm({ pledgeId }: { pledgeId: string }) {
  const t = useTranslations('funding.pledge');
  return <ActionForm action={applyPledgeApprovalAction} hidden={{ pledgeId }} submit={t('applyApproval')} />;
}

export function CancelPledgeForm({ pledgeId }: { pledgeId: string }) {
  const t = useTranslations('funding.pledge');
  return (
    <ActionForm action={cancelPledgeAction} hidden={{ pledgeId }} submit={t('cancel')} variant="danger">
      <Reason id="pc-reason" label={t('reason')} />
    </ActionForm>
  );
}

/** The carrier hands one lot over at the institution; another person confirms on their phone. */
export function HandoverForm({ pledgeId, kind, lots, staff, rule }: { pledgeId: string; kind: 'deliver' | 'collect'; lots: Opt[]; staff: Opt[]; rule: RunnerLocationRule }) {
  const t = useTranslations('funding.pledge');
  return (
    <ActionForm action={kind === 'deliver' ? startPledgeDeliveryAction : startPledgeCollectionAction} hidden={{ pledgeId }} submit={t(kind === 'deliver' ? 'deliver' : 'collect')} keepOpen>
      <div className="grid gap-4 sm:grid-cols-2">
        <Pick id={`ph-lot-${kind}`} name="lotId" label={t('deliverLot')} options={lots} />
        <Pick id={`ph-staff-${kind}`} name="staffId" label={t(kind === 'deliver' ? 'receiver' : 'carrier')} options={staff} />
      </div>
      <GeoField required rule={rule} />
    </ActionForm>
  );
}

export function ReceiptForm({ pledgeId, memberName, ai = false }: { pledgeId: string; memberName: string; ai?: boolean }) {
  const t = useTranslations('funding.pledge');
  const f = useTranslations('funding.files');
  const [fileKey, setFileKey] = useState<string | null>(null);
  const [read, setRead] = useState<{ state: 'idle' | 'reading' } | { state: 'done'; s: PledgeReceiptSuggestion; n: number } | { state: 'error'; message: string }>({ state: 'idle' });
  const n = read.state === 'done' ? read.n : 0;
  const sug = read.state === 'done' ? read.s : null;
  const v = (k: keyof PledgeReceiptSuggestion, fallback = '') => sug?.[k].value ?? fallback;
  const hint = (k: keyof PledgeReceiptSuggestion) => (sug ? (sug[k].value === null ? t('aiNotRead') : sug[k].confidence < 0.85 ? t('aiCheck') : undefined) : undefined);
  const onRead = async () => {
    if (!fileKey) return;
    setRead({ state: 'reading' });
    const r = await readPledgeReceiptAction(pledgeId, fileKey);
    setRead(r.status === 'ok' && r.data ? { state: 'done', s: r.data, n: n + 1 } : { state: 'error', message: r.status === 'error' ? r.message : t('aiFailed') });
  };
  const field = (k: keyof PledgeReceiptSuggestion, name: string, label: string, id: string, extra: React.InputHTMLAttributes<HTMLInputElement>, fallback = '') => (
    <Field label={label} htmlFor={id} hint={hint(k)}><Input key={`${id}-${n}`} id={id} name={name} defaultValue={v(k, fallback)} {...extra} /></Field>
  );
  return (
    <ActionForm action={recordPledgeReceiptAction} hidden={{ pledgeId }} submit={t('recordReceipt')}>
      <UploadField owner={{ pledgeId }} name="receiptFileKey" label={f('receipt')} inputId="pr-file" onSaved={setFileKey} />
      {ai && fileKey && (
        <div className="space-y-1">
          <Button type="button" variant="secondary" onClick={onRead} disabled={read.state === 'reading'}>{read.state === 'reading' ? t('aiReading') : t('aiRead')}</Button>
          {read.state === 'done' && <p className="text-xs text-muted" role="status">{t('aiDone')}</p>}
          {read.state === 'error' && <p className="text-xs text-danger" role="alert">{read.message}</p>}
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        {field('institutionPledgeNo', 'institutionPledgeNo', t('pledgeNo'), 'pr-no', { required: true, maxLength: 60 })}
        {field('receiptDate', 'receiptDate', t('receiptDate'), 'pr-date', { type: 'date', required: true })}
        {field('dueDate', 'dueDate', t('dueDate'), 'pr-due', { type: 'date', required: true })}
        {field('received', 'received', t('received'), 'pr-amt', { inputMode: 'decimal', required: true })}
        {field('ratePct', 'ratePct', t('receiptRate'), 'pr-rate', { inputMode: 'decimal', required: true })}
        {field('charges', 'charges', t('charges'), 'pr-ch', { inputMode: 'decimal' }, '0')}
        {field('grossGrams', 'grossGrams', t('instGross'), 'pr-g', { inputMode: 'decimal', required: true })}
        {field('netGrams', 'netGrams', t('instNet'), 'pr-n', { inputMode: 'decimal', required: true })}
        {field('valuation', 'valuation', t('valuation'), 'pr-v', { inputMode: 'decimal' })}
      </div>
      {field('nameOnReceipt', 'nameOnReceipt', t('nameOnReceipt'), 'pr-name', { required: true, maxLength: 120 }, memberName)}
    </ActionForm>
  );
}

export function ConfirmReceiptForm({ pledgeId }: { pledgeId: string }) {
  const t = useTranslations('funding.pledge');
  return <ActionForm action={confirmPledgeReceiptAction} hidden={{ pledgeId }} submit={t('confirmReceipt')} />;
}

export function AcceptGapForm({ pledgeId }: { pledgeId: string }) {
  const t = useTranslations('funding.pledge');
  return (
    <ActionForm action={acceptPledgeGapAction} hidden={{ pledgeId }} submit={t('acceptGap')}>
      <Reason id="pg-reason" label={t('gapNote')} />
    </ActionForm>
  );
}

export function MoneyInForm({ pledgeId, accounts, today }: { pledgeId: string; accounts: Opt[]; today: string }) {
  const t = useTranslations('funding.pledge');
  return (
    <ActionForm action={confirmPledgeMoneyAction} hidden={{ pledgeId }} submit={t('confirmMoney')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('moneyDate')} htmlFor="pm-date"><Input id="pm-date" name="moneyInDate" type="date" max={today} defaultValue={today} required /></Field>
        <Pick id="pm-acct" name="accountId" label={t('bankAccount')} options={accounts} />
      </div>
    </ActionForm>
  );
}

export function RequestReleaseForm({ pledgeId }: { pledgeId: string }) {
  const t = useTranslations('funding.pledge');
  return (
    <ActionForm action={requestPledgeReleaseAction} hidden={{ pledgeId }} submit={t('requestRelease')}>
      <Reason id="prr-reason" label={t('reason')} />
    </ActionForm>
  );
}

export function ApplyReleaseForm({ pledgeId }: { pledgeId: string }) {
  const t = useTranslations('funding.pledge');
  return <ActionForm action={applyPledgeReleaseAction} hidden={{ pledgeId }} submit={t('applyRelease')} />;
}

export function ReleasePaymentForm({ pledgeId, accounts, today, interestRupees }: { pledgeId: string; accounts: Opt[]; today: string; interestRupees: string }) {
  const t = useTranslations('funding.pledge');
  const f = useTranslations('funding.files');
  return (
    <ActionForm action={recordPledgeReleasePaymentAction} hidden={{ pledgeId }} submit={t('recordPayment')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('paidOn')} htmlFor="rp-date"><Input id="rp-date" name="paidOn" type="date" max={today} defaultValue={today} required /></Field>
        <Pick id="rp-acct" name="accountId" label={t('bankAccount')} options={accounts} />
        <Field label={t('interestPaid')} htmlFor="rp-int"><Input id="rp-int" name="interest" inputMode="decimal" defaultValue={interestRupees} required /></Field>
        <Field label={t('paymentRef')} htmlFor="rp-ref"><Input id="rp-ref" name="paymentRef" required minLength={3} maxLength={60} /></Field>
      </div>
      <UploadField owner={{ pledgeId }} name="slipFileKey" label={f('slip')} inputId="rp-slip" />
    </ActionForm>
  );
}

export function ConfirmReleasePaymentForm({ pledgeId }: { pledgeId: string }) {
  const t = useTranslations('funding.pledge');
  return <ActionForm action={confirmPledgeReleasePaymentAction} hidden={{ pledgeId }} submit={t('confirmPayment')} />;
}

// ------------------------------------------------------------------------------------------------- Stage 7 · B2

export function DuePlanForm({ pledgeId, current }: { pledgeId: string; current: string | null }) {
  const t = useTranslations('funding.pledge');
  return (
    <ActionForm action={setPledgeDuePlanAction} hidden={{ pledgeId }} submit={t('setPlan')}>
      <fieldset className="flex flex-wrap gap-4">
        <legend className="sr-only">{t('plan')}</legend>
        {(['RENEW', 'RELEASE'] as const).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="plan" value={k} required defaultChecked={current === k} /> {t(`plan_${k}`)}</label>
        ))}
      </fieldset>
      <Field label={t('note')} htmlFor="dp-note"><Input id="dp-note" name="note" maxLength={500} /></Field>
    </ActionForm>
  );
}

export function RenewalForm({ pledgeId, minDate, changes = [] }: { pledgeId: string; minDate: string; changes?: Opt[] }) {
  const t = useTranslations('funding.pledge');
  const f = useTranslations('funding.files');
  return (
    <ActionForm action={recordPledgeRenewalAction} hidden={{ pledgeId }} submit={t('recordRenewal')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('newDueDate')} htmlFor="rn-due"><Input id="rn-due" name="newDueDate" type="date" min={minDate} required /></Field>
        <Field label={t('newPledgeNo')} htmlFor="rn-no"><Input id="rn-no" name="newPledgeNo" maxLength={60} /></Field>
        {changes.length > 0 && (
          <Field label={t('renewalChange')} htmlFor="rn-change">
            <Select id="rn-change" name="changeId" defaultValue="">
              <option value="">{t('sameAmount')}</option>
              {changes.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </Select>
          </Field>
        )}
      </div>
      <UploadField owner={{ pledgeId }} name="receiptFileKey" label={f('renewal')} inputId="rn-file" />
      <Field label={t('note')} htmlFor="rn-note"><Input id="rn-note" name="note" maxLength={500} /></Field>
    </ActionForm>
  );
}

export function ConfirmRenewalForm({ pledgeId, money }: { pledgeId: string; money?: { accounts: Opt[]; today: string } }) {
  const t = useTranslations('funding.pledge');
  return (
    <ActionForm action={confirmPledgeRenewalAction} hidden={{ pledgeId }} submit={t('confirmRenewal')}>
      {money && (
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('moneyMovedOn')} htmlFor="cr-date"><Input id="cr-date" name="moneyDate" type="date" max={money.today} defaultValue={money.today} required /></Field>
          <Pick id="cr-acct" name="accountId" label={t('bankAccount')} options={money.accounts} />
          <Field label={t('paymentRef')} htmlFor="cr-ref"><Input id="cr-ref" name="paymentRef" maxLength={60} /></Field>
        </div>
      )}
    </ActionForm>
  );
}

export function InterestPaymentForm({ pledgeId, accounts, today }: { pledgeId: string; accounts: Opt[]; today: string }) {
  const t = useTranslations('funding.pledge');
  const f = useTranslations('funding.files');
  return (
    <ActionForm action={recordPledgeInterestAction} hidden={{ pledgeId }} submit={t('recordInterest')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('paidOn')} htmlFor="ip-date"><Input id="ip-date" name="paidOn" type="date" max={today} defaultValue={today} required /></Field>
        <Pick id="ip-acct" name="accountId" label={t('bankAccount')} options={accounts} />
        <Field label={t('amountPaid')} htmlFor="ip-amt"><Input id="ip-amt" name="amount" inputMode="decimal" required /></Field>
        <Field label={t('paymentRef')} htmlFor="ip-ref"><Input id="ip-ref" name="paymentRef" required minLength={3} maxLength={60} /></Field>
      </div>
      <UploadField owner={{ pledgeId }} name="slipFileKey" label={f('interestSlip')} inputId="ip-slip" />
    </ActionForm>
  );
}

export function ConfirmInterestForm({ pledgeId }: { pledgeId: string }) {
  const t = useTranslations('funding.pledge');
  return <ActionForm action={confirmPledgeInterestAction} hidden={{ pledgeId }} submit={t('confirmInterest')} />;
}

export function NoticeForm({ pledgeId, today }: { pledgeId: string; today: string }) {
  const t = useTranslations('funding.pledge');
  const f = useTranslations('funding.files');
  const [kind, setKind] = useState<'NOTICE' | 'MARGIN_CALL'>('NOTICE');
  return (
    <ActionForm action={recordInstitutionNoticeAction} hidden={{ pledgeId }} submit={t('recordNotice')}>
      <fieldset className="flex flex-wrap gap-4">
        <legend className="text-sm font-medium text-ink">{t('noticeKind')}</legend>
        {(['NOTICE', 'MARGIN_CALL'] as const).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} /> {t(`kind_${k}`)}
          </label>
        ))}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('receivedOn')} htmlFor="nt-date"><Input id="nt-date" name="receivedOn" type="date" max={today} defaultValue={today} required /></Field>
        {kind === 'MARGIN_CALL' && <Field label={t('instDeadline')} htmlFor="nt-dl"><Input id="nt-dl" name="institutionDeadline" type="date" min={today} /></Field>}
        {kind === 'MARGIN_CALL' && <Field label={t('shortfall')} htmlFor="nt-sf"><Input id="nt-sf" name="shortfall" inputMode="decimal" required /></Field>}
      </div>
      <Field label={t('summary')} htmlFor="nt-sum"><Textarea id="nt-sum" name="summary" rows={2} minLength={3} maxLength={1000} required /></Field>
      {kind === 'MARGIN_CALL' && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-ink">{t('options')}</legend>
          {(['ADD_GOLD', 'PART_REPAY', 'RELEASE', 'OTHER'] as const).map((o) => (
            <div key={o} className="grid items-end gap-2 sm:grid-cols-[12rem_10rem_1fr]">
              <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name={`opt_${o}`} className="size-5" /> {t(`option_${o}`)}</label>
              <Field label={t('optionCost')} htmlFor={`nt-c-${o}`}><Input id={`nt-c-${o}`} name={`cost_${o}`} inputMode="decimal" /></Field>
              <Field label={t('optionNote')} htmlFor={`nt-n-${o}`}><Input id={`nt-n-${o}`} name={`note_${o}`} maxLength={300} /></Field>
            </div>
          ))}
        </fieldset>
      )}
      <UploadField owner={{ pledgeId }} name="photoFileKey" label={f('notice')} inputId="nt-file" />
    </ActionForm>
  );
}

export function DecideMarginCallForm({ pledgeId, noticeId, options }: { pledgeId: string; noticeId: string; options: Opt[] }) {
  const t = useTranslations('funding.pledge');
  return (
    <ActionForm action={decideMarginCallAction} hidden={{ pledgeId, noticeId }} submit={t('choose')}>
      <Pick id={`mc-opt-${noticeId}`} name="option" label={t('options')} options={options} />
      <Field label={t('why')} htmlFor={`mc-why-${noticeId}`}><Textarea id={`mc-why-${noticeId}`} name="reason" rows={2} minLength={3} maxLength={500} required /></Field>
    </ActionForm>
  );
}

export function ResolveNoticeForm({ pledgeId, noticeId }: { pledgeId: string; noticeId: string }) {
  const t = useTranslations('funding.pledge');
  return (
    <ActionForm action={resolvePledgeNoticeAction} hidden={{ pledgeId, noticeId }} submit={t('resolve')}>
      <Field label={t('resolution')} htmlFor={`nr-${noticeId}`}><Textarea id={`nr-${noticeId}`} name="resolution" rows={2} minLength={3} maxLength={1000} required /></Field>
    </ActionForm>
  );
}

// ------------------------------------------------------------------- B2b opening pledges

const METHODS = ['SIMPLE_DAILY_365', 'SIMPLE_DAILY_360', 'MONTHLY_FLAT', 'MONTHLY_COMPOUND'] as const;

/** The Banker lists a pledge running at go-live from the institution's statement (the statement wins). */
export function RegisterOpeningForm({ openingId, members, institutionBranches, loans }: { openingId: string; members: Opt[]; institutionBranches: Opt[]; loans: Opt[] }) {
  const t = useTranslations('funding.pledgeOpening');
  const tc = useTranslations('funding.card');
  return (
    <ActionForm action={registerPledgeOpeningAction} hidden={{ openingId }} submit={t('register')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Pick id="po-member" name="memberId" label={t('member')} options={members} />
        <Pick id="po-ib" name="institutionBranchId" label={t('institution')} options={institutionBranches} />
        <Field label={t('pledgeNo')} htmlFor="po-no"><Input id="po-no" name="institutionPledgeNo" required maxLength={60} /></Field>
        <Field label={t('amount')} htmlFor="po-amount"><Input id="po-amount" name="amount" inputMode="decimal" required /></Field>
        <Field label={t('ratePct')} htmlFor="po-rate"><Input id="po-rate" name="ratePct" inputMode="decimal" required /></Field>
        <Field label={tc('interestMethod')} htmlFor="po-method">
          <Select id="po-method" name="interestMethod" required defaultValue="">
            <option value="" disabled>—</option>
            {METHODS.map((m) => <option key={m} value={m}>{tc(`interest.${m}`)}</option>)}
          </Select>
        </Field>
        <Field label={tc('minimumDays')} htmlFor="po-min"><Input id="po-min" name="minimumDays" type="number" min={0} defaultValue={0} required /></Field>
        <Field label={t('receiptDate')} htmlFor="po-rd"><Input id="po-rd" name="receiptDate" type="date" required /></Field>
        <Field label={t('dueDate')} htmlFor="po-dd"><Input id="po-dd" name="dueDate" type="date" required /></Field>
        <Field label={t('goLiveDate')} htmlFor="po-gl"><Input id="po-gl" name="goLiveDate" type="date" required /></Field>
        <Field label={t('accrued')} htmlFor="po-acc" hint={t('accruedHint')}><Input id="po-acc" name="accrued" inputMode="decimal" defaultValue="0" required /></Field>
      </div>
      <UploadField owner={{ pledgeId: openingId, opening: 'true' }} name="statementFileKey" label={t('statement')} inputId="po-statement" />
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">{t('loans')}</legend>
        <p className="text-xs text-muted">{t('loansHint')}</p>
        {[0, 1, 2, 3, 4].map((n) => (
          <div key={n} className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr]">
            <Field label={t('loan', { n: n + 1 })} htmlFor={`po-loan${n}`}>
              <Select id={`po-loan${n}`} name={`loan${n}`} defaultValue="" required={n === 0}>
                <option value="">—</option>
                {loans.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </Select>
            </Field>
            <Field label={t('gross')} htmlFor={`po-gross${n}`}><Input id={`po-gross${n}`} name={`gross${n}`} inputMode="decimal" /></Field>
            <Field label={t('net')} htmlFor={`po-net${n}`}><Input id={`po-net${n}`} name={`net${n}`} inputMode="decimal" /></Field>
          </div>
        ))}
      </fieldset>
      <Field label={t('differences')} htmlFor="po-diff" hint={t('differencesHint')}><Textarea id="po-diff" name="differences" rows={2} maxLength={2000} /></Field>
      <Field label={t('note')} htmlFor="po-note"><Textarea id="po-note" name="registerNote" rows={2} maxLength={1000} /></Field>
    </ActionForm>
  );
}

export function OpeningDecision({ openingId, version, step }: { openingId: string; version: number; step: 'confirm' | 'differences' | 'signOff' }) {
  const t = useTranslations('funding.pledgeOpening');
  const action = step === 'confirm' ? confirmPledgeOpeningAction : step === 'differences' ? signPledgeOpeningDifferencesAction : signOffPledgeOpeningAction;
  return <ActionForm action={action} hidden={{ openingId, version: String(version) }} submit={t(`do.${step}`)} />;
}

export function RejectOpeningForm({ openingId, version }: { openingId: string; version: number }) {
  const t = useTranslations('funding.pledgeOpening');
  return (
    <ActionForm action={rejectPledgeOpeningAction} hidden={{ openingId, version: String(version) }} submit={t('do.reject')}>
      <Reason id={`po-rej-${openingId}`} label={t('rejectReason')} />
    </ActionForm>
  );
}

// ------------------------------------------------------------------- B2c amount changes, part releases, complaints

export function AmountChangeForm({ pledgeId }: { pledgeId: string }) {
  const t = useTranslations('funding.pledge');
  return (
    <ActionForm action={requestPledgeAmountChangeAction} hidden={{ pledgeId }} submit={t('askAmountChange')}>
      <Field label={t('newAmount')} htmlFor="ac-amt"><Input id="ac-amt" name="newAmount" inputMode="decimal" required /></Field>
      <Reason id="ac-reason" label={t('reason')} />
    </ActionForm>
  );
}

export function PartReleaseForm({ pledgeId, lots }: { pledgeId: string; lots: Opt[] }) {
  const t = useTranslations('funding.pledge');
  return (
    <ActionForm action={requestPledgePartReleaseAction} hidden={{ pledgeId }} submit={t('askPartRelease')}>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium text-ink">{t('partLots')}</legend>
        {lots.map((l) => (
          <label key={l.id} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="lotId" value={l.id} className="size-5" /> {l.label}</label>
        ))}
      </fieldset>
      <Field label={t('repay')} htmlFor="pr-amt"><Input id="pr-amt" name="repay" inputMode="decimal" required /></Field>
      <Reason id="pr-reason" label={t('reason')} />
    </ActionForm>
  );
}

export function ChangeStepForm({ pledgeId, changeId, step }: { pledgeId: string; changeId: string; step: 'apply' | 'confirm' }) {
  const t = useTranslations('funding.pledge');
  return <ActionForm action={step === 'apply' ? applyPledgePartReleaseAction : confirmPartReleasePaymentAction} hidden={{ pledgeId, changeId }} submit={t(step === 'apply' ? 'applyPartRelease' : 'confirmPartPayment')} />;
}

export function CancelChangeForm({ pledgeId, changeId }: { pledgeId: string; changeId: string }) {
  const t = useTranslations('funding.pledge');
  return (
    <ActionForm action={cancelPledgeChangeAction} hidden={{ pledgeId, changeId }} submit={t('cancelChange')} variant="secondary">
      <Reason id={`cc-${changeId}`} label={t('reason')} />
    </ActionForm>
  );
}

export function PartPaymentForm({ pledgeId, changeId, accounts, today }: { pledgeId: string; changeId: string; accounts: Opt[]; today: string }) {
  const t = useTranslations('funding.pledge');
  const f = useTranslations('funding.files');
  return (
    <ActionForm action={recordPartReleasePaymentAction} hidden={{ pledgeId, changeId }} submit={t('recordPartPayment')}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('paidOn')} htmlFor="pp-date"><Input id="pp-date" name="paidOn" type="date" max={today} defaultValue={today} required /></Field>
        <Pick id="pp-acct" name="accountId" label={t('bankAccount')} options={accounts} />
        <Field label={t('paymentRef')} htmlFor="pp-ref"><Input id="pp-ref" name="paymentRef" required minLength={3} maxLength={60} /></Field>
      </div>
      <UploadField owner={{ pledgeId }} name="slipFileKey" label={f('slip')} inputId="pp-slip" />
    </ActionForm>
  );
}

export function ComplaintForm({ pledgeId, lots }: { pledgeId: string; lots: Opt[] }) {
  const t = useTranslations('funding.pledge');
  const f = useTranslations('funding.files');
  return (
    <ActionForm action={raisePledgeComplaintAction} hidden={{ pledgeId }} submit={t('raiseComplaint')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Pick id="pc-lot" name="lotId" label={t('complaintLot')} options={lots} />
        <Field label={t('complaintKind')} htmlFor="pc-kind">
          <Select id="pc-kind" name="kind" required defaultValue="">
            <option value="" disabled>—</option>
            <option value="MISSING">{t('complaint_MISSING')}</option>
            <option value="DAMAGED">{t('complaint_DAMAGED')}</option>
          </Select>
        </Field>
      </div>
      <Field label={t('complaintWhat')} htmlFor="pc-desc"><Textarea id="pc-desc" name="description" rows={2} minLength={3} maxLength={2000} required /></Field>
      <Field label={t('complaintLetter')} htmlFor="pc-letter"><Textarea id="pc-letter" name="letterText" rows={5} minLength={10} maxLength={5000} required /></Field>
      <UploadField owner={{ pledgeId }} name="photoFileKey" label={f('notice')} inputId="pc-photo" />
    </ActionForm>
  );
}

export function ComplaintStepForm({ pledgeId, complaintId, step, today }: { pledgeId: string; complaintId: string; step: 'approve' | 'send' | 'resolve'; today: string }) {
  const t = useTranslations('funding.pledge');
  const action = step === 'approve' ? approvePledgeComplaintLetterAction : step === 'send' ? sendPledgeComplaintAction : resolvePledgeComplaintAction;
  return (
    <ActionForm action={action} hidden={{ pledgeId, complaintId }} submit={t(`complaintDo_${step}`)}>
      {step === 'send' && <Field label={t('sentOn')} htmlFor={`cs-${complaintId}`}><Input id={`cs-${complaintId}`} name="sentOn" type="date" max={today} defaultValue={today} required /></Field>}
      {step === 'resolve' && <Field label={t('resolution')} htmlFor={`cv-${complaintId}`}><Textarea id={`cv-${complaintId}`} name="resolution" rows={2} minLength={3} maxLength={1000} required /></Field>}
    </ActionForm>
  );
}

export function DismissRecommendationForm({ recommendationId }: { recommendationId: string }) {
  const t = useTranslations('funding.optimiser');
  return (
    <details>
      <summary className="cursor-pointer text-xs">{t('dismiss')}</summary>
      <div className="pt-2">
        <ActionForm action={dismissRecommendationAction} hidden={{ recommendationId }} submit={t('dismissSubmit')} variant="secondary">
          <Reason id={`dr-${recommendationId}`} label={t('dismissReason')} />
        </ActionForm>
      </div>
    </details>
  );
}
