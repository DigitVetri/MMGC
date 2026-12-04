'use client';
// Stage 7 · D: investor and investment forms. Files go up one at a time through /funding/files?for=investor.
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Field, Input, Select, Textarea } from '@mmgc/ui';
import { ActionForm, UploadField } from '../funding/forms';
import {
  addInvestorAccountAction, cancelInvestmentAction, clearInvestorHoldAction, confirmInvestmentAction, createInvestorAction, placeInvestorHoldAction,
  recordInvestmentAction, retireInvestorAccountAction, setInvestorConsentAction, setInvestorFilesAction, setInvestorTdsAction, verifyInvestorAccountAction,
  verifyInvestorKycAction, preparePayoutRunAction, recordInvestorPaymentAction, confirmInvestorPaymentAction, rejectInvestorPaymentAction,
  cancelInvestorPayoutAction, cancelPayoutRunAction, recordMaturityInstructionAction, markInvestorDeathAction,
  registerOpeningInvestmentAction, confirmOpeningInvestmentAction,
} from './actions';

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const Choose = ({ id, name, label, options, t, required = true, value }: { id: string; name: string; label: string; options: readonly string[]; t: (k: string) => string; required?: boolean; value?: string }) => (
  <Field label={label} htmlFor={id}>
    <Select id={id} name={name} required={required} defaultValue={value ?? ''}>
      <option value="" disabled={required}>{t('choose')}</option>
      {options.map((o) => <option key={o} value={o}>{t(`${name}_${o}`)}</option>)}
    </Select>
  </Field>
);

export function CreateInvestorForm({ branches, relations, forms }: { branches: { id: string; name: string }[]; relations: string[]; forms: string[] }) {
  const t = useTranslations('investors');
  return (
    <ActionForm action={createInvestorAction} hidden={{}} submit={t('create')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('fullName')} htmlFor="iv-name"><Input id="iv-name" name="fullName" required minLength={2} maxLength={120} /></Field>
        <Field label={t('phone')} htmlFor="iv-phone"><Input id="iv-phone" name="phone" inputMode="numeric" pattern="[6-9][0-9]{9}" required /></Field>
        <Field label={t('email')} htmlFor="iv-email"><Input id="iv-email" name="email" type="email" maxLength={120} /></Field>
        <Field label={t('branch')} htmlFor="iv-branch">
          <Select id="iv-branch" name="branchId" required defaultValue={branches.length === 1 ? branches[0]!.id : ''}>
            <option value="" disabled>{t('choose')}</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Choose id="iv-rel" name="relation" label={t('relation')} options={relations} t={t as never} />
        <Choose id="iv-form" name="form" label={t('form')} options={forms} t={t as never} />
        <Field label={t('dateOfBirth')} htmlFor="iv-dob" hint={t('dobHint')}><Input id="iv-dob" name="dateOfBirth" type="date" max={today()} /></Field>
        <Field label={t('pan')} htmlFor="iv-pan"><Input id="iv-pan" name="pan" autoComplete="off" pattern="[A-Za-z]{5}[0-9]{4}[A-Za-z]" maxLength={10} /></Field>
        <Field label={t('nomineeName')} htmlFor="iv-nn"><Input id="iv-nn" name="nomineeName" maxLength={120} /></Field>
        <Field label={t('nomineeRelation')} htmlFor="iv-nr"><Input id="iv-nr" name="nomineeRelation" maxLength={60} /></Field>
        <Field label={t('nomineePhone')} htmlFor="iv-np"><Input id="iv-np" name="nomineePhone" inputMode="numeric" pattern="[6-9][0-9]{9}" /></Field>
        <Field label={t('agentName')} htmlFor="iv-an" hint={t('agentHint')}><Input id="iv-an" name="agentName" maxLength={120} /></Field>
        <Field label={t('agentPct')} htmlFor="iv-ap"><Input id="iv-ap" name="agentPct" inputMode="decimal" /></Field>
      </div>
    </ActionForm>
  );
}

export function InvestorFilesForm({ investorId }: { investorId: string }) {
  const t = useTranslations('investors');
  const [count, setCount] = useState(4);
  return (
    <ActionForm action={setInvestorFilesAction} hidden={{ investorId }} submit={t('saveFiles')}>
      <p className="text-sm text-muted">{t('filesHint')}</p>
      {Array.from({ length: count }, (_, i) => <UploadField key={i} owner={{ investorId }} name="kycFileKey" label={t('kycFile', { n: i + 1 })} inputId={`ivk-${i}`} />)}
      {count < 10 && <Button type="button" variant="secondary" onClick={() => setCount(count + 1)}>{t('anotherFile')}</Button>}
    </ActionForm>
  );
}

export const VerifyInvestorKycForm = ({ investorId }: { investorId: string }) => {
  const t = useTranslations('investors');
  return <ActionForm action={verifyInvestorKycAction} hidden={{ investorId }} submit={t('verifyKyc')} />;
};

export const ConsentForm = ({ investorId, given }: { investorId: string; given: boolean }) => {
  const t = useTranslations('investors');
  return <ActionForm action={setInvestorConsentAction} hidden={{ investorId, given: String(!given) }} submit={given ? t('consentWithdraw') : t('consentGive')} variant="secondary" />;
};

export function TdsProfileForm({ investorId, value }: { investorId: string; value: { panStatus: string; rateBps: number | null; form15Fy: string | null; cert: { rateBps: number; from: string; to: string } | null } }) {
  const t = useTranslations('investors');
  return (
    <ActionForm action={setInvestorTdsAction} hidden={{ investorId }} submit={t('saveTds')}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Choose id="tp-pan" name="panStatus" label={t('panStatus')} options={['VALID', 'NONE', 'INOPERATIVE']} t={t as never} value={value.panStatus} />
        <Field label={t('tdsRate')} htmlFor="tp-rate" hint={t('tdsRateHint')}><Input id="tp-rate" name="rate" inputMode="decimal" defaultValue={value.rateBps === null ? '' : String(value.rateBps / 100)} /></Field>
        <Field label={t('form15Fy')} htmlFor="tp-fy" hint={t('form15Hint')}><Input id="tp-fy" name="form15Fy" type="date" defaultValue={value.form15Fy ?? ''} /></Field>
      </div>
      <UploadField owner={{ investorId }} name="form15FileKey" label={t('form15File')} inputId="tp-15" />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('certRate')} htmlFor="tp-cr"><Input id="tp-cr" name="certRate" inputMode="decimal" defaultValue={value.cert ? String(value.cert.rateBps / 100) : ''} /></Field>
        <Field label={t('certFrom')} htmlFor="tp-cf"><Input id="tp-cf" name="certFrom" type="date" defaultValue={value.cert?.from ?? ''} /></Field>
        <Field label={t('certTo')} htmlFor="tp-ct"><Input id="tp-ct" name="certTo" type="date" defaultValue={value.cert?.to ?? ''} /></Field>
      </div>
    </ActionForm>
  );
}

export function HoldForm({ investorId }: { investorId: string }) {
  const t = useTranslations('investors');
  return (
    <ActionForm action={placeInvestorHoldAction} hidden={{ investorId }} submit={t('placeHold')} variant="secondary">
      <Choose id="ih-kind" name="kind" label={t('holdKind')} options={['DEATH', 'KYC_EXPIRED', 'BANK_UNVERIFIED', 'DISPUTE', 'ATTACHMENT', 'OTHER']} t={t as never} />
      <Field label={t('note')} htmlFor="ih-note"><Textarea id="ih-note" name="note" rows={2} minLength={3} maxLength={1000} required /></Field>
    </ActionForm>
  );
}

export function ClearHoldForm({ investorId, holdId }: { investorId: string; holdId: string }) {
  const t = useTranslations('investors');
  return (
    <ActionForm action={clearInvestorHoldAction} hidden={{ investorId, holdId }} submit={t('clearHold')} variant="secondary">
      <Field label={t('note')} htmlFor={`ic-${holdId}`}><Textarea id={`ic-${holdId}`} name="note" rows={2} minLength={3} maxLength={1000} required /></Field>
    </ActionForm>
  );
}

export function AddAccountForm({ investorId }: { investorId: string }) {
  const t = useTranslations('investors');
  return (
    <ActionForm action={addInvestorAccountAction} hidden={{ investorId }} submit={t('addAccount')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('holderName')} htmlFor="ia-h"><Input id="ia-h" name="holderName" required maxLength={120} /></Field>
        <Field label={t('accountNumber')} htmlFor="ia-n"><Input id="ia-n" name="accountNumber" inputMode="numeric" autoComplete="off" required /></Field>
        <Field label={t('ifsc')} htmlFor="ia-i"><Input id="ia-i" name="ifsc" required pattern="[A-Za-z]{4}0[A-Za-z0-9]{6}" /></Field>
        <Field label={t('bankName')} htmlFor="ia-b"><Input id="ia-b" name="bankName" required maxLength={80} /></Field>
        <Choose id="ia-p" name="proofKind" label={t('proofKind')} options={['CANCELLED_CHEQUE', 'BANK_STATEMENT', 'TEST_TRANSFER']} t={t as never} />
      </div>
      <UploadField owner={{ investorId }} name="proofFileKey" label={t('proofFile')} inputId="ia-f" />
    </ActionForm>
  );
}

export const VerifyAccountForm = ({ investorId, accountId }: { investorId: string; accountId: string }) => {
  const t = useTranslations('investors');
  return <ActionForm action={verifyInvestorAccountAction} hidden={{ investorId, accountId }} submit={t('verifyAccount')} />;
};

export function RetireAccountForm({ investorId, accountId }: { investorId: string; accountId: string }) {
  const t = useTranslations('investors');
  return (
    <details><summary className="cursor-pointer text-xs">{t('retireAccount')}</summary>
      <ActionForm action={retireInvestorAccountAction} hidden={{ investorId, accountId }} submit={t('retireAccount')} variant="secondary">
        <Field label={t('reason')} htmlFor={`ir-${accountId}`}><Textarea id={`ir-${accountId}`} name="reason" rows={2} minLength={3} maxLength={1000} required /></Field>
      </ActionForm>
    </details>
  );
}

export function RecordInvestmentForm({ investors, accounts, tenures, frequencies, cardHint }: {
  investors: { id: string; label: string }[]; accounts: { id: string; name: string; kind: 'BANK' | 'CASH' }[]; tenures: number[]; frequencies: string[]; cardHint: string | null;
}) {
  const t = useTranslations('investors');
  return (
    <ActionForm action={recordInvestmentAction} hidden={{}} submit={t('record')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('investor')} htmlFor="ri-inv">
          <Select id="ri-inv" name="investorId" required defaultValue={investors.length === 1 ? investors[0]!.id : ''}>
            <option value="" disabled>{t('choose')}</option>
            {investors.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </Select>
        </Field>
        <Field label={t('amount')} htmlFor="ri-amt"><Input id="ri-amt" name="amount" inputMode="decimal" required /></Field>
        <Field label={t('rate')} htmlFor="ri-rate" hint={cardHint ?? undefined}><Input id="ri-rate" name="rate" inputMode="decimal" required /></Field>
        <Field label={t('tenure')} htmlFor="ri-ten">
          <Select id="ri-ten" name="tenureMonths" required defaultValue="">
            <option value="" disabled>{t('choose')}</option>
            {tenures.map((m) => <option key={m} value={m}>{t('months', { n: m })}</option>)}
          </Select>
        </Field>
        <Choose id="ri-freq" name="frequency" label={t('frequency')} options={frequencies} t={t as never} />
        <Choose id="ri-mode" name="mode" label={t('mode')} options={['BANK', 'CASH']} t={t as never} value="BANK" />
        <Field label={t('intoAccount')} htmlFor="ri-acc">
          <Select id="ri-acc" name="intoAccountId" required defaultValue="">
            <option value="" disabled>{t('choose')}</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
        <Field label={t('paymentRef')} htmlFor="ri-ref"><Input id="ri-ref" name="paymentRef" required minLength={3} maxLength={60} /></Field>
        <Field label={t('claimedDate')} htmlFor="ri-cd"><Input id="ri-cd" name="claimedDate" type="date" max={today()} required /></Field>
        <Field label={t('receiptDate')} htmlFor="ri-rd"><Input id="ri-rd" name="receiptDate" type="date" max={today()} required defaultValue={today()} /></Field>
      </div>
    </ActionForm>
  );
}

export function ConfirmInvestmentForm({ investmentId }: { investmentId: string }) {
  const t = useTranslations('investors');
  return (
    <ActionForm action={confirmInvestmentAction} hidden={{ investmentId }} submit={t('confirm')}>
      <Field label={t('moneyDate')} htmlFor="ci-d" hint={t('moneyDateHint')}><Input id="ci-d" name="moneyDate" type="date" max={today()} required /></Field>
    </ActionForm>
  );
}

export function CancelInvestmentForm({ investmentId }: { investmentId: string }) {
  const t = useTranslations('investors');
  return (
    <details><summary className="cursor-pointer text-sm">{t('cancel')}</summary>
      <ActionForm action={cancelInvestmentAction} hidden={{ investmentId }} submit={t('cancel')} variant="danger">
        <Field label={t('reason')} htmlFor="cx-r"><Textarea id="cx-r" name="reason" rows={2} minLength={3} maxLength={1000} required /></Field>
      </ActionForm>
    </details>
  );
}

// ------------------------------------------------------------------------------------------------ D2: payout runs

export function PreparePayoutRunForm({ branches }: { branches: { id: string; name: string }[] }) {
  const t = useTranslations('investors.payoutRuns');
  return (
    <ActionForm action={preparePayoutRunAction} hidden={{}} submit={t('prepare')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('branch')} htmlFor="pr-b">
          <Select id="pr-b" name="branchId" required defaultValue={branches.length === 1 ? branches[0]!.id : ''}>
            <option value="" disabled>{t('choose')}</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label={t('upTo')} htmlFor="pr-d" hint={t('upToHint')}><Input id="pr-d" name="upTo" type="date" defaultValue={today()} required /></Field>
      </div>
    </ActionForm>
  );
}

export function RecordInvestorPaymentForm({ runId, payoutId, investorId, accounts }: { runId: string; payoutId: string; investorId: string; accounts: { id: string; name: string }[] }) {
  const t = useTranslations('investors.payoutRuns');
  return (
    <details><summary className="cursor-pointer text-sm text-accent">{t('recordPayment')}</summary>
      <ActionForm action={recordInvestorPaymentAction} hidden={{ runId, payoutId }} submit={t('recordPayment')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('fromAccount')} htmlFor={`rp-a-${payoutId}`}>
            <Select id={`rp-a-${payoutId}`} name="fromAccountId" required defaultValue={accounts.length === 1 ? accounts[0]!.id : ''}>
              <option value="" disabled>{t('choose')}</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
          <Field label={t('paidOn')} htmlFor={`rp-d-${payoutId}`}><Input id={`rp-d-${payoutId}`} name="paidOn" type="date" max={today()} defaultValue={today()} required /></Field>
          <Field label={t('utr')} htmlFor={`rp-u-${payoutId}`}><Input id={`rp-u-${payoutId}`} name="paymentRef" minLength={3} maxLength={60} required autoComplete="off" /></Field>
          <UploadField owner={{ investorId }} name="proofFileKey" label={t('slip')} inputId={`rp-f-${payoutId}`} />
        </div>
      </ActionForm>
    </details>
  );
}

export function ConfirmInvestorPaymentForm({ runId, payoutId }: { runId: string; payoutId: string }) {
  const t = useTranslations('investors.payoutRuns');
  return (
    <div className="space-y-2">
      <ActionForm action={confirmInvestorPaymentAction} hidden={{ runId, payoutId }} submit={t('confirmPayment')} />
      <details><summary className="cursor-pointer text-sm">{t('rejectPayment')}</summary>
        <ActionForm action={rejectInvestorPaymentAction} hidden={{ runId, payoutId }} submit={t('rejectPayment')} variant="danger">
          <Field label={t('reason')} htmlFor={`rj-${payoutId}`}><Textarea id={`rj-${payoutId}`} name="reason" rows={2} minLength={3} maxLength={1000} required /></Field>
        </ActionForm>
      </details>
    </div>
  );
}

export function CancelInvestorPayoutForm({ runId, payoutId }: { runId: string; payoutId: string }) {
  const t = useTranslations('investors.payoutRuns');
  return (
    <details><summary className="cursor-pointer text-sm">{t('takeOut')}</summary>
      <ActionForm action={cancelInvestorPayoutAction} hidden={{ runId, payoutId }} submit={t('takeOut')} variant="danger">
        <Field label={t('reason')} htmlFor={`co-${payoutId}`}><Textarea id={`co-${payoutId}`} name="reason" rows={2} minLength={3} maxLength={1000} required /></Field>
      </ActionForm>
    </details>
  );
}

export function CancelPayoutRunForm({ runId }: { runId: string }) {
  const t = useTranslations('investors.payoutRuns');
  return (
    <details><summary className="cursor-pointer text-sm">{t('cancelRun')}</summary>
      <ActionForm action={cancelPayoutRunAction} hidden={{ runId }} submit={t('cancelRun')} variant="danger">
        <Field label={t('reason')} htmlFor="cr-r"><Textarea id="cr-r" name="reason" rows={2} minLength={3} maxLength={1000} required /></Field>
      </ActionForm>
    </details>
  );
}

// ------------------------------------------------------------------------------------------------ D3: maturity, death

export function MaturityInstructionForm({ investmentId, current }: { investmentId: string; current: string | null }) {
  const t = useTranslations('investors.maturity');
  return (
    <ActionForm action={recordMaturityInstructionAction} hidden={{ investmentId }} submit={t('save')}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('instruction')} htmlFor={`mi-${investmentId}`}>
          <Select id={`mi-${investmentId}`} name="instruction" required defaultValue={current ?? ''}>
            <option value="" disabled>{t('choose')}</option>
            {(['REPAY', 'RENEW', 'HOLD'] as const).map((o) => <option key={o} value={o}>{t(`i_${o}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('note')} htmlFor={`mn-${investmentId}`} hint={t('noteHint')}><Input id={`mn-${investmentId}`} name="note" minLength={3} maxLength={500} required /></Field>
      </div>
    </ActionForm>
  );
}

export function InvestorDeathForm({ investorId, documents }: { investorId: string; documents: string | null }) {
  const t = useTranslations('investors.death');
  return (
    <details><summary className="cursor-pointer text-sm">{t('record')}</summary>
      {documents && <p className="text-sm text-muted">{t('documents', { list: documents })}</p>}
      <ActionForm action={markInvestorDeathAction} hidden={{ investorId }} submit={t('record')} variant="danger">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('diedOn')} htmlFor="dd-d"><Input id="dd-d" name="diedOn" type="date" max={today()} required /></Field>
          <UploadField owner={{ investorId }} name="certificateFileKey" label={t('certificate')} inputId="dd-f" />
        </div>
        <Field label={t('note')} htmlFor="dd-n"><Textarea id="dd-n" name="note" rows={2} minLength={3} maxLength={1000} required /></Field>
      </ActionForm>
    </details>
  );
}

// ------------------------------------------------------------------------------------------------ D4: opening investments

export function OpeningInvestmentForm({ investorId, rule, frequencies }: { investorId: string; rule: 'PAID_UP_TO' | 'START_DATE'; frequencies: readonly string[] }) {
  const t = useTranslations('investors');
  const o = useTranslations('investors.opening');
  return (
    <ActionForm action={registerOpeningInvestmentAction} hidden={{ investorId }} submit={o('enter')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={o('oldRef')} htmlFor="oi-ref"><Input id="oi-ref" name="oldRef" required maxLength={60} /></Field>
        <Field label={o('amount')} htmlFor="oi-amt"><Input id="oi-amt" name="amount" inputMode="decimal" required /></Field>
        <Field label={o('ratePct')} htmlFor="oi-rate"><Input id="oi-rate" name="ratePct" inputMode="decimal" required /></Field>
        <Field label={o('tenureMonths')} htmlFor="oi-ten"><Input id="oi-ten" name="tenureMonths" type="number" min={1} max={240} required /></Field>
        <Field label={t('frequency')} htmlFor="oi-fq">
          <Select id="oi-fq" name="frequency" required defaultValue="">
            <option value="" disabled>{t('choose')}</option>
            {frequencies.map((f) => <option key={f} value={f}>{t(`frequency_${f}` as never)}</option>)}
          </Select>
        </Field>
        <Field label={o('startDate')} htmlFor="oi-sd"><Input id="oi-sd" name="startDate" type="date" max={today()} required /></Field>
        {rule === 'PAID_UP_TO'
          ? <Field label={o('paidUpTo')} htmlFor="oi-pu" hint={o('paidUpToHint')}><Input id="oi-pu" name="paidUpTo" type="date" max={today()} required /></Field>
          : <Field label={o('paid')} htmlFor="oi-pd" hint={o('paidHint')}><Input id="oi-pd" name="paid" inputMode="decimal" required /></Field>}
        <Field label={o('fyInterest')} htmlFor="oi-fi" hint={o('fyHint')}><Input id="oi-fi" name="fyInterest" inputMode="decimal" defaultValue="0" required /></Field>
        <Field label={o('fyTds')} htmlFor="oi-ft"><Input id="oi-ft" name="fyTds" inputMode="decimal" defaultValue="0" required /></Field>
        <UploadField owner={{ investorId }} name="fileKey" label={o('file')} inputId="oi-f" />
      </div>
    </ActionForm>
  );
}

export function ConfirmOpeningInvestmentForm({ investmentId }: { investmentId: string }) {
  const o = useTranslations('investors.opening');
  return <ActionForm action={confirmOpeningInvestmentAction} hidden={{ investmentId }} submit={o('confirm')} />;
}
