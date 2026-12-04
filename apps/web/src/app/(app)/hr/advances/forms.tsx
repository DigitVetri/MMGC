'use client';
import { useTranslations } from 'next-intl';
import { Field, Input, Select, Textarea } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import {
  approveSettlementAction, clearExitAction, decideAdvanceAction, decideClaimAction, markExitAction, payAdvanceAction, paySettlementAction, prepareSettlementAction, requestAdvanceAction, submitClaimAction,
} from './actions';

type Opt = { id: string; name: string };

export function RequestAdvanceForm({ maxMonths }: { maxMonths: number }) {
  const t = useTranslations('hr.money');
  return (
    <ActionForm action={requestAdvanceAction} hidden={{}} submit={t('ask')}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('rupees')} htmlFor="ra-r"><Input id="ra-r" name="rupees" inputMode="decimal" required /></Field>
        <Field label={t('months')} htmlFor="ra-m"><Input id="ra-m" name="months" type="number" min={1} max={maxMonths} defaultValue={1} required /></Field>
        <Field label={t('reason')} htmlFor="ra-w"><Input id="ra-w" name="reason" minLength={5} required /></Field>
      </div>
    </ActionForm>
  );
}

export function SubmitClaimForm({ categories, today }: { categories: { code: string; name: string }[]; today: string }) {
  const t = useTranslations('hr.money');
  return (
    <ActionForm action={submitClaimAction} hidden={{}} submit={t('submit')}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('category')} htmlFor="sc-c"><Select id="sc-c" name="category" required>{categories.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</Select></Field>
        <Field label={t('spentOn')} htmlFor="sc-d"><Input id="sc-d" name="spentOn" type="date" max={today} required /></Field>
        <Field label={t('rupees')} htmlFor="sc-r"><Input id="sc-r" name="rupees" inputMode="decimal" required /></Field>
        <Field label={t('billNo')} htmlFor="sc-b"><Input id="sc-b" name="billNo" /></Field>
        <Field label={t('note')} htmlFor="sc-n"><Input id="sc-n" name="note" minLength={3} required /></Field>
      </div>
    </ActionForm>
  );
}

export function DecideForm({ id, kind }: { id: string; kind: 'advance' | 'claim' }) {
  const t = useTranslations('hr.money');
  const action = kind === 'advance' ? decideAdvanceAction : decideClaimAction;
  return (
    <div className="flex flex-wrap gap-2">
      <ActionForm action={action} hidden={{ id, decision: 'APPROVE' }} submit={t('approve')} />
      <details><summary className="cursor-pointer text-xs">{t('reject')}</summary>
        <ActionForm action={action} hidden={{ id, decision: 'REJECT' }} submit={t('reject')} variant="danger">
          <Field label={t('why')} htmlFor={`dr-${id}`}><Input id={`dr-${id}`} name="note" minLength={3} required /></Field>
        </ActionForm>
      </details>
    </div>
  );
}

export function PayForm({ id, idName, kind, step, banks }: { id: string; idName: 'id' | 'exitId'; kind: 'advance' | 'settlement'; step: 'prepare' | 'check'; banks: Opt[] }) {
  const t = useTranslations('hr.money');
  const action = kind === 'advance' ? payAdvanceAction : paySettlementAction;
  return (
    <ActionForm action={action} hidden={{ [idName]: id, step }} submit={step === 'prepare' ? t('preparePay') : t('checkPay')}>
      {step === 'prepare'
        ? <Field label={t('fromBank')} htmlFor={`pf-${id}`}><Select id={`pf-${id}`} name="fromAccountId" required>{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        : <Field label={t('reference')} htmlFor={`pf-${id}`}><Input id={`pf-${id}`} name="reference" minLength={4} required /></Field>}
    </ActionForm>
  );
}

export function MarkExitForm({ people, kinds, today }: { people: Opt[]; kinds: { code: string; name: string }[]; today: string }) {
  const t = useTranslations('hr.exits');
  return (
    <ActionForm action={markExitAction} hidden={{}} submit={t('mark')} variant="danger">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('person')} htmlFor="me-p"><Select id="me-p" name="employeeId" required>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        <Field label={t('kind')} htmlFor="me-k"><Select id="me-k" name="kind" required>{kinds.map((k) => <option key={k.code} value={k.code}>{k.name}</option>)}</Select></Field>
        <Field label={t('lastDay')} htmlFor="me-d"><Input id="me-d" name="lastDay" type="date" defaultValue={today} required /></Field>
      </div>
      <Field label={t('reason')} htmlFor="me-r"><Input id="me-r" name="reason" minLength={5} required /></Field>
    </ActionForm>
  );
}

export function ClearDeskForm({ exitId, desk }: { exitId: string; desk: string }) {
  const t = useTranslations('hr.exits');
  return <ActionForm action={clearExitAction} hidden={{ exitId, desk }} submit={t('clear')} />;
}

export function SettlementForm({ exitId, current }: { exitId: string; current: string }) {
  const t = useTranslations('hr.exits');
  return (
    <ActionForm action={prepareSettlementAction} hidden={{ exitId }} submit={t('prepare')}>
      <Field label={t('items')} htmlFor="st-i"><Textarea id="st-i" name="items" rows={5} defaultValue={current} /></Field>
    </ActionForm>
  );
}

export function ApproveSettlementForm({ exitId }: { exitId: string }) {
  const t = useTranslations('hr.exits');
  return <ActionForm action={approveSettlementAction} hidden={{ exitId }} submit={t('approve')} />;
}
