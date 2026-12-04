'use client';
// Stage 7 · A: IPM member and institution forms. Files go up one at a time through /funding/files; their keys travel
// with the form as hidden fields.
import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Input, Select, Textarea } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';
import {
  addInstitutionBranchAction, addIpmAccountAction, applyIpmChangeAction, createIpmMemberAction, cutIpmLimitsAction, decideRateCardAction,
  institutionDecisionAction, proposeInstitutionAction, proposeRateCardAction, raiseIpmChangeAction, retireIpmAccountAction, setIpmMemberFilesAction,
  stopIpmMemberAction, verifyIpmAccountAction, verifyIpmKycAction, answerIpmStatementAction, markIpmStatementSentAction,
} from './actions';

type Action = (p: ActionState, fd: FormData) => Promise<ActionState>;

/** One form: hidden fields, the fields, a banner on error, the message when done. */
export function ActionForm({ action, hidden, children, submit, variant, keepOpen }: {
  action: Action; hidden: Record<string, string>; children?: ReactNode; submit: string; variant?: 'primary' | 'secondary' | 'danger'; keepOpen?: boolean;
}) {
  const f = useFormAction(action, IDLE as ActionState);
  const err = f.state.status === 'error' ? f.state.fieldErrors : undefined;
  if (f.state.status === 'ok' && !keepOpen) return <Alert tone="ok">{f.state.message}</Alert>;
  return (
    <form method="post" onSubmit={f.onSubmit} className="space-y-3">
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      {err && Object.keys(err).length > 0 && <ul className="text-sm text-danger">{Object.entries(err).map(([k, v]) => <li key={k}>{v}</li>)}</ul>}
      {(f.clientError || f.state.status === 'error') && <Alert tone="danger">{f.clientError ?? (f.state.status === 'error' ? f.state.message : '')}</Alert>}
      {f.state.status === 'ok' && keepOpen && <Alert tone="ok">{f.state.message}</Alert>}
      <Button type="submit" variant={variant} disabled={f.pending}>{submit}</Button>
    </form>
  );
}

const Reason = ({ id, label }: { id: string; label: string }) => (
  <Field label={label} htmlFor={id}><Textarea id={id} name="reason" rows={2} minLength={3} maxLength={1000} required /></Field>
);

/** Uploads one file of a member or a pledge; on success its key goes with the form as `name`. */
export function UploadField({ owner, name, label, inputId, onSaved }: { owner: { memberId: string } | { pledgeId: string; opening?: 'true' } | { investorId: string }; name: string; label: string; inputId: string; onSaved?: (key: string) => void }) {
  const t = useTranslations('funding.files');
  const [state, setState] = useState<{ kind: 'idle' | 'uploading' } | { kind: 'saved'; key: string } | { kind: 'error'; message: string }>({ kind: 'idle' });
  const onChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setState({ kind: 'uploading' });
    const body = new FormData();
    body.set('file', file, file.name);
    for (const [k, v] of Object.entries(owner)) body.set(k, v);
    body.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
    try {
      const res = await fetch('pledgeId' in owner ? '/funding/files?for=pledge' : 'investorId' in owner ? '/funding/files?for=investor' : '/funding/files', { method: 'POST', body, credentials: 'same-origin' });
      const j = (await res.json().catch(() => null)) as { ok?: boolean; fileKey?: string; message?: string } | null;
      setState(res.ok && j?.ok && j.fileKey ? { kind: 'saved', key: j.fileKey } : { kind: 'error', message: j?.message ?? t('failed') });
      if (res.ok && j?.ok && j.fileKey) onSaved?.(j.fileKey);
    } catch {
      setState({ kind: 'error', message: t('failed') });
    }
  };
  return (
    <div className="space-y-1">
      <Field label={label} htmlFor={inputId} error={state.kind === 'error' ? state.message : undefined}>
        <input id={inputId} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={onChange} disabled={state.kind === 'uploading'} className="block min-h-11 text-sm" />
      </Field>
      {state.kind === 'uploading' && <p className="text-xs text-muted" role="status">{t('uploading')}</p>}
      {state.kind === 'saved' && (<><input type="hidden" name={name} value={state.key} /><p className="text-xs text-ok" role="status">{t('saved')}</p></>)}
    </div>
  );
}

const MemberFile = ({ memberId, ...rest }: { memberId: string; name: string; label: string; inputId: string }) => <UploadField owner={{ memberId }} {...rest} />;

// ------------------------------------------------------------------------------------------------------------ members

export function CreateMemberForm({ branches }: { branches: { id: string; name: string }[] }) {
  const t = useTranslations('funding.member');
  return (
    <ActionForm action={createIpmMemberAction} hidden={{}} submit={t('create')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('fullName')} htmlFor="im-name"><Input id="im-name" name="fullName" required minLength={2} maxLength={120} /></Field>
        <Field label={t('phone')} htmlFor="im-phone"><Input id="im-phone" name="phone" inputMode="numeric" pattern="[6-9][0-9]{9}" required /></Field>
        <Field label={t('branch')} htmlFor="im-branch">
          <Select id="im-branch" name="branchId" required defaultValue={branches.length === 1 ? branches[0]!.id : ''}>
            <option value="" disabled>{t('choose')}</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label={t('standInName')} htmlFor="im-sname" hint={t('standInHint')}><Input id="im-sname" name="standInName" maxLength={120} /></Field>
        <Field label={t('standInPhone')} htmlFor="im-sphone"><Input id="im-sphone" name="standInPhone" inputMode="numeric" pattern="[6-9][0-9]{9}" /></Field>
      </div>
    </ActionForm>
  );
}

export function MemberFilesForm({ memberId }: { memberId: string }) {
  const t = useTranslations('funding.member');
  const [count, setCount] = useState(2);
  return (
    <ActionForm action={setIpmMemberFilesAction} hidden={{ memberId }} submit={t('saveFiles')}>
      <p className="text-sm text-muted">{t('filesHint')}</p>
      {Array.from({ length: count }, (_, i) => <MemberFile key={i} memberId={memberId} name="kycFileKey" label={t('kycFile', { n: i + 1 })} inputId={`kyc-${i}`} />)}
      {count < 10 && <Button type="button" variant="secondary" onClick={() => setCount(count + 1)}>{t('anotherFile')}</Button>}
      <MemberFile memberId={memberId} name="agreementFileKey" label={t('agreement')} inputId="kyc-agreement" />
    </ActionForm>
  );
}

export function VerifyKycForm({ memberId }: { memberId: string }) {
  const t = useTranslations('funding.member');
  return <ActionForm action={verifyIpmKycAction} hidden={{ memberId }} submit={t('verifyKyc')} />;
}

type Fee = { type: 'NONE' } | { type: 'MONTHLY_FIXED'; amountPaise: string; tds: Tds } | { type: 'PERCENT_PA_OF_PLEDGED' | 'ONCE_PERCENT_OF_PLEDGE'; rateBps: number; tds: Tds };
type Tds = { section: string; rateBps: number; thresholdPaise: string } | null;
const rupees = (p: string | null | undefined) => (p ? (Number(p) / 100).toString() : '');

export function RaiseChangeForm({ memberId, limits, fee }: { memberId: string; limits: { outstandingCapPaise: string; perInstitutionCapPaise: string } | null; fee: Fee | null }) {
  const t = useTranslations('funding.member');
  const [type, setType] = useState<string>(fee?.type ?? '');
  const tds = fee && fee.type !== 'NONE' ? fee.tds : null;
  return (
    <ActionForm action={raiseIpmChangeAction} hidden={{ memberId }} submit={t('raiseChange')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('outstandingCap')} htmlFor="ic-total"><Input id="ic-total" name="outstandingCap" inputMode="decimal" required defaultValue={rupees(limits?.outstandingCapPaise)} /></Field>
        <Field label={t('perInstitutionCap')} htmlFor="ic-per"><Input id="ic-per" name="perInstitutionCap" inputMode="decimal" required defaultValue={rupees(limits?.perInstitutionCapPaise)} /></Field>
        <Field label={t('feeType')} htmlFor="ic-fee">
          <Select id="ic-fee" name="feeType" required value={type} onChange={(e) => setType(e.target.value)}>
            <option value="" disabled>{t('choose')}</option>
            {(['NONE', 'MONTHLY_FIXED', 'PERCENT_PA_OF_PLEDGED', 'ONCE_PERCENT_OF_PLEDGE'] as const).map((k) => <option key={k} value={k}>{t(`fee.${k}`)}</option>)}
          </Select>
        </Field>
        {type === 'MONTHLY_FIXED' && <Field label={t('feeAmount')} htmlFor="ic-fa"><Input id="ic-fa" name="feeAmount" inputMode="decimal" required defaultValue={fee?.type === 'MONTHLY_FIXED' ? rupees(fee.amountPaise) : ''} /></Field>}
        {(type === 'PERCENT_PA_OF_PLEDGED' || type === 'ONCE_PERCENT_OF_PLEDGE') && (
          <Field label={t('feeRate')} htmlFor="ic-fr"><Input id="ic-fr" name="feeRate" inputMode="decimal" required defaultValue={fee && 'rateBps' in fee ? String(fee.rateBps / 100) : ''} /></Field>
        )}
      </div>
      {type && type !== 'NONE' && (
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('tdsSection')} htmlFor="ic-ts" hint={t('tdsHint')}><Input id="ic-ts" name="tdsSection" maxLength={20} defaultValue={tds?.section ?? ''} /></Field>
          <Field label={t('tdsRate')} htmlFor="ic-tr"><Input id="ic-tr" name="tdsRate" inputMode="decimal" defaultValue={tds ? String(tds.rateBps / 100) : ''} /></Field>
          <Field label={t('tdsThreshold')} htmlFor="ic-tt"><Input id="ic-tt" name="tdsThreshold" inputMode="decimal" defaultValue={rupees(tds?.thresholdPaise)} /></Field>
        </div>
      )}
      <Reason id="ic-reason" label={t('reason')} />
    </ActionForm>
  );
}

export function ApplyChangeForm({ requestId }: { requestId: string }) {
  const t = useTranslations('funding.member');
  return <ActionForm action={applyIpmChangeAction} hidden={{ requestId }} submit={t('apply')} />;
}

export function CutLimitsForm({ memberId }: { memberId: string }) {
  const t = useTranslations('funding.member');
  return (
    <ActionForm action={cutIpmLimitsAction} hidden={{ memberId }} submit={t('cutSubmit')} variant="secondary">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('outstandingCap')} htmlFor="cut-total"><Input id="cut-total" name="outstandingCap" inputMode="decimal" required /></Field>
        <Field label={t('perInstitutionCap')} htmlFor="cut-per"><Input id="cut-per" name="perInstitutionCap" inputMode="decimal" required /></Field>
      </div>
      <Reason id="cut-reason" label={t('reason')} />
    </ActionForm>
  );
}

export function StopMemberForm({ memberId }: { memberId: string }) {
  const t = useTranslations('funding.member');
  return (
    <ActionForm action={stopIpmMemberAction} hidden={{ memberId }} submit={t('stop')} variant="danger">
      <Reason id="stop-reason" label={t('stopReason')} />
    </ActionForm>
  );
}

export function AddAccountForm({ memberId, holder }: { memberId: string; holder: string }) {
  const t = useTranslations('funding.member');
  return (
    <ActionForm action={addIpmAccountAction} hidden={{ memberId }} submit={t('addAccount')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('holderName')} htmlFor="ia-holder"><Input id="ia-holder" name="holderName" required defaultValue={holder} /></Field>
        <Field label={t('accountNumber')} htmlFor="ia-no"><Input id="ia-no" name="accountNumber" inputMode="numeric" autoComplete="off" required /></Field>
        <Field label={t('ifsc')} htmlFor="ia-ifsc"><Input id="ia-ifsc" name="ifsc" required pattern="[A-Za-z]{4}0[A-Za-z0-9]{6}" /></Field>
        <Field label={t('bankName')} htmlFor="ia-bank"><Input id="ia-bank" name="bankName" required /></Field>
      </div>
      <MemberFile memberId={memberId} name="proofFileKey" label={t('accountProof')} inputId="ia-proof" />
    </ActionForm>
  );
}

export function VerifyAccountForm({ memberId, accountId }: { memberId: string; accountId: string }) {
  const t = useTranslations('funding.member');
  return <ActionForm action={verifyIpmAccountAction} hidden={{ memberId, accountId }} submit={t('verifyAccount')} />;
}

export function RetireAccountForm({ memberId, accountId }: { memberId: string; accountId: string }) {
  const t = useTranslations('funding.member');
  return (
    <ActionForm action={retireIpmAccountAction} hidden={{ memberId, accountId }} submit={t('retireAccount')} variant="secondary">
      <Reason id={`ra-${accountId}`} label={t('reason')} />
    </ActionForm>
  );
}

// ------------------------------------------------------------------------------------------------------- institutions

export function ProposeInstitutionForm() {
  const t = useTranslations('funding.institution');
  return (
    <ActionForm action={proposeInstitutionAction} hidden={{}} submit={t('propose')}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('type')} htmlFor="in-type">
          <Select id="in-type" name="type" required defaultValue="">
            <option value="" disabled>{t('choose')}</option>
            {(['BANK', 'NBFC', 'PAWN_BROKER'] as const).map((k) => <option key={k} value={k}>{t(`types.${k}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('name')} htmlFor="in-name"><Input id="in-name" name="name" required minLength={2} maxLength={120} /></Field>
        <Field label={t('registrationNo')} htmlFor="in-reg"><Input id="in-reg" name="registrationNo" maxLength={60} /></Field>
      </div>
    </ActionForm>
  );
}

export function InstitutionDecisionForm({ institutionId, what, flag }: { institutionId: string; what: 'approve' | 'stop' | 'restart' | 'flag'; flag?: string }) {
  const t = useTranslations('funding.institution');
  return (
    <ActionForm action={institutionDecisionAction} hidden={{ institutionId, what }} submit={t(`do_${what}`)} variant={what === 'stop' ? 'danger' : what === 'flag' ? 'secondary' : 'primary'}>
      {what === 'flag' && (
        <Field label={t('flag')} htmlFor="in-flag">
          <Select id="in-flag" name="flag" defaultValue={flag}>
            {(['NORMAL', 'PREFERRED', 'AVOID'] as const).map((k) => <option key={k} value={k}>{t(`flags.${k}`)}</option>)}
          </Select>
        </Field>
      )}
      {what !== 'approve' && <Reason id={`in-${what}-reason`} label={t('reason')} />}
    </ActionForm>
  );
}

export function AddBranchForm({ institutionId, branches }: { institutionId: string; branches: { id: string; name: string }[] }) {
  const t = useTranslations('funding.institution');
  return (
    <ActionForm action={addInstitutionBranchAction} hidden={{ institutionId }} submit={t('addBranch')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('branchName')} htmlFor="ib-name"><Input id="ib-name" name="name" required minLength={2} maxLength={60} /></Field>
        <Field label={t('town')} htmlFor="ib-town"><Input id="ib-town" name="town" required minLength={2} maxLength={60} /></Field>
        <Field label={t('contactName')} htmlFor="ib-cn"><Input id="ib-cn" name="contactName" maxLength={120} /></Field>
        <Field label={t('contactPhone')} htmlFor="ib-cp"><Input id="ib-cp" name="contactPhone" inputMode="numeric" pattern="[0-9]{10,12}" /></Field>
        <Field label={t('mmgcBranch')} htmlFor="ib-mb" hint={t('mmgcBranchHint')}>
          <Select id="ib-mb" name="mmgcBranchId" required defaultValue={branches.length === 1 ? branches[0]!.id : ''}>
            <option value="" disabled>{t('choose')}</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
      </div>
    </ActionForm>
  );
}

export function RateCardForm({ institutionId, branchId, today }: { institutionId: string; branchId: string; today: string }) {
  const t = useTranslations('funding.card');
  const [method, setMethod] = useState('PER_GRAM_BY_PURITY');
  const id = (k: string) => `rc-${branchId.slice(0, 8)}-${k}`;
  return (
    <ActionForm action={proposeRateCardAction} hidden={{ institutionId, branchId }} submit={t('propose')}>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('valuation')}</legend>
        {(['PER_GRAM_BY_PURITY', 'PERCENT_OF_VALUE'] as const).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="valuationMethod" value={k} checked={method === k} onChange={() => setMethod(k)} /> {t(`method.${k}`)}</label>
        ))}
        {method === 'PER_GRAM_BY_PURITY' ? (
          <div className="grid gap-4 sm:grid-cols-4">
            {['999', '916', '875', '750'].map((p) => <Field key={p} label={t('perGram', { purity: p })} htmlFor={id(p)}><Input id={id(p)} name={`perGram${p}`} inputMode="decimal" /></Field>)}
          </div>
        ) : <Field label={t('valuePercent')} htmlFor={id('vp')}><Input id={id('vp')} name="valuePercent" inputMode="decimal" required className="max-w-32" /></Field>}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('minPerPledge')} htmlFor={id('min')}><Input id={id('min')} name="minPerPledge" inputMode="decimal" required defaultValue="0" /></Field>
        <Field label={t('maxPerPledge')} htmlFor={id('max')}><Input id={id('max')} name="maxPerPledge" inputMode="decimal" /></Field>
        <Field label={t('perPersonCap')} htmlFor={id('pp')}><Input id={id('pp')} name="perPersonCap" inputMode="decimal" /></Field>
        <Field label={t('tenures')} htmlFor={id('ten')} hint={t('tenuresHint')}><Input id={id('ten')} name="tenures" required placeholder="90, 180, 365" /></Field>
        <Field label={t('interestMethod')} htmlFor={id('im')}>
          <Select id={id('im')} name="interestMethod" required defaultValue="">
            <option value="" disabled>{t('choose')}</option>
            {(['SIMPLE_DAILY_365', 'SIMPLE_DAILY_360', 'MONTHLY_FLAT', 'MONTHLY_COMPOUND'] as const).map((k) => <option key={k} value={k}>{t(`interest.${k}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('interestRate')} htmlFor={id('ir')}><Input id={id('ir')} name="interestRate" inputMode="decimal" required /></Field>
        <Field label={t('minimumDays')} htmlFor={id('md')}><Input id={id('md')} name="minimumDays" type="number" min={0} max={365} defaultValue="0" /></Field>
        <Field label={t('penalRate')} htmlFor={id('pr')}><Input id={id('pr')} name="penalRate" inputMode="decimal" required defaultValue="0" /></Field>
        <Field label={t('otherCharges')} htmlFor={id('oc')}><Input id={id('oc')} name="otherCharges" inputMode="decimal" required defaultValue="0" /></Field>
        <Field label={t('partRelease')} htmlFor={id('pa')}>
          <Select id={id('pa')} name="partRelease" defaultValue="no"><option value="yes">{t('yes')}</option><option value="no">{t('no')}</option></Select>
        </Field>
        <Field label={t('earlyRelease')} htmlFor={id('er')}><Input id={id('er')} name="earlyRelease" inputMode="decimal" required defaultValue="0" /></Field>
        <Field label={t('latestPledgeTime')} htmlFor={id('lp')}><Input id={id('lp')} name="latestPledgeTime" type="time" required defaultValue="15:30" /></Field>
        <Field label={t('latestReleaseTime')} htmlFor={id('lr')}><Input id={id('lr')} name="latestReleaseTime" type="time" required defaultValue="15:00" /></Field>
        <Field label={t('effectiveFrom')} htmlFor={id('ef')}><Input id={id('ef')} name="effectiveFrom" type="date" required defaultValue={today} /></Field>
      </div>
      <Field label={t('refusedJewels')} htmlFor={id('rj')} hint={t('refusedHint')}><Textarea id={id('rj')} name="refusedJewels" rows={2} /></Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('marginRule')}</legend>
        <p className="text-xs text-muted">{t('marginHint')}</p>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('marginLtv')} htmlFor={id('ml')}><Input id={id('ml')} name="marginLtv" inputMode="decimal" /></Field>
          <Field label={t('marginDays')} htmlFor={id('mdays')}><Input id={id('mdays')} name="marginDays" type="number" min={0} max={90} /></Field>
          <Field label={t('marginAction')} htmlFor={id('ma')}>
            <Select id={id('ma')} name="marginAction" defaultValue="AUCTION_NOTICE">
              {(['AUCTION_NOTICE', 'PENAL_INTEREST', 'DEMAND_REPAYMENT', 'OTHER'] as const).map((k) => <option key={k} value={k}>{t(`marginActions.${k}`)}</option>)}
            </Select>
          </Field>
        </div>
        <Field label={t('marginNote')} htmlFor={id('mn')}><Input id={id('mn')} name="marginNote" maxLength={500} /></Field>
      </fieldset>
      <Field label={t('note')} htmlFor={id('note')}><Textarea id={id('note')} name="note" rows={2} maxLength={1000} /></Field>
    </ActionForm>
  );
}

export function DecideRateCardForm({ institutionId, rateCardId }: { institutionId: string; rateCardId: string }) {
  const t = useTranslations('funding.card');
  return (
    <div className="flex flex-wrap gap-4">
      <ActionForm action={decideRateCardAction} hidden={{ institutionId, rateCardId, decision: 'APPROVE' }} submit={t('approve')} />
      <ActionForm action={decideRateCardAction} hidden={{ institutionId, rateCardId, decision: 'REJECT' }} submit={t('reject')} variant="secondary">
        <Field label={t('rejectReason')} htmlFor={`rr-${rateCardId}`}><Input id={`rr-${rateCardId}`} name="reason" maxLength={1000} /></Field>
      </ActionForm>
    </div>
  );
}

// ------------------------------------------------------------------- B2d member statements

export function StatementSentForm({ memberId, statementId }: { memberId: string; statementId: string }) {
  const t = useTranslations('funding.statement');
  return <ActionForm action={markIpmStatementSentAction} hidden={{ memberId, statementId }} submit={t('markSent')} variant="secondary" />;
}

export function StatementAnswerForm({ memberId, statementId }: { memberId: string; statementId: string }) {
  const t = useTranslations('funding.statement');
  const [outcome, setOutcome] = useState<'CONFIRMED' | 'DISPUTED'>('CONFIRMED');
  return (
    <ActionForm action={answerIpmStatementAction} hidden={{ memberId, statementId, outcome }} submit={t(outcome === 'CONFIRMED' ? 'saveSigned' : 'saveDispute')} variant={outcome === 'CONFIRMED' ? 'primary' : 'danger'}>
      <fieldset className="flex flex-wrap gap-4">
        <legend className="sr-only">{t('answer')}</legend>
        {(['CONFIRMED', 'DISPUTED'] as const).map((o) => (
          <label key={o} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="radio" name={`answer-${statementId}`} value={o} checked={outcome === o} onChange={() => setOutcome(o)} className="size-5" /> {t(`outcome_${o}`)}
          </label>
        ))}
      </fieldset>
      {outcome === 'CONFIRMED'
        ? <UploadField owner={{ memberId }} name="signedFileKey" label={t('signedCopy')} inputId={`st-file-${statementId}`} />
        : <Field label={t('disputeNote')} htmlFor={`st-note-${statementId}`}><Textarea id={`st-note-${statementId}`} name="note" rows={2} minLength={3} maxLength={1000} required /></Field>}
    </ActionForm>
  );
}
