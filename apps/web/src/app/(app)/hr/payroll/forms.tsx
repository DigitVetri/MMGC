'use client';
import { useTranslations } from 'next-intl';
import { Field, Input, Select } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import {
  adjustLineAction, approveRunAction, checkPaymentAction, decideSalaryAction, preparePaymentAction, preparePayrollAction, proposeSalaryAction, reviewRunAction,
} from './actions';

type Opt = { id: string; name: string };

export function ProposeSalaryForm({ people, components }: { people: Opt[]; components: { code: string; name: string }[] }) {
  const t = useTranslations('hr.payroll');
  return (
    <ActionForm action={proposeSalaryAction} hidden={{}} submit={t('propose')}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('person')} htmlFor="ps-p"><Select id="ps-p" name="employeeId" required>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        <Field label={t('from')} htmlFor="ps-f"><Input id="ps-f" name="effectiveFrom" type="date" required /></Field>
        <Field label={t('note')} htmlFor="ps-n"><Input id="ps-n" name="note" minLength={3} required /></Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        {components.map((c) => <Field key={c.code} label={`${c.name} (₹ / month)`} htmlFor={`ps-${c.code}`}><Input id={`ps-${c.code}`} name={`c_${c.code}`} inputMode="decimal" /></Field>)}
      </div>
    </ActionForm>
  );
}

export function DecideSalaryForm({ structureId }: { structureId: string }) {
  const t = useTranslations('hr.payroll');
  return (
    <div className="flex gap-2">
      <ActionForm action={decideSalaryAction} hidden={{ structureId, decision: 'APPROVE' }} submit={t('approve')} />
      <ActionForm action={decideSalaryAction} hidden={{ structureId, decision: 'REJECT' }} submit={t('reject')} variant="danger" />
    </div>
  );
}

export function PrepareRunForm({ month, label }: { month?: string; label?: string }) {
  const t = useTranslations('hr.payroll');
  if (month) return <ActionForm action={preparePayrollAction} hidden={{ month }} submit={label ?? t('prepare')} />;
  return (
    <ActionForm action={preparePayrollAction} hidden={{}} submit={t('prepare')}>
      <Field label={t('month')} htmlFor="pr-m"><Input id="pr-m" name="month" type="month" required /></Field>
    </ActionForm>
  );
}

export function AdjustLineForm({ lineId, month }: { lineId: string; month: string }) {
  const t = useTranslations('hr.payroll');
  return (
    <ActionForm action={adjustLineAction} hidden={{ lineId, month }} submit={t('adjust')}>
      <div className="grid gap-2 sm:grid-cols-3">
        <Field label={t('adjustKind')} htmlFor={`aj-k-${lineId}`}><Select id={`aj-k-${lineId}`} name="kind"><option value="DEDUCTION">{t('deduction')}</option><option value="EARNING">{t('earning')}</option></Select></Field>
        <Field label={t('label')} htmlFor={`aj-l-${lineId}`}><Input id={`aj-l-${lineId}`} name="label" minLength={2} required /></Field>
        <Field label={t('rupees')} htmlFor={`aj-r-${lineId}`}><Input id={`aj-r-${lineId}`} name="rupees" inputMode="decimal" required /></Field>
      </div>
    </ActionForm>
  );
}

export function RunStepForm({ step, runId, month }: { step: 'review' | 'approve'; runId: string; month: string }) {
  const t = useTranslations('hr.payroll');
  return <ActionForm action={step === 'review' ? reviewRunAction : approveRunAction} hidden={{ runId, month }} submit={step === 'review' ? t('review') : t('approveRun')} />;
}

export function PreparePaymentForm({ runId, month, banks }: { runId: string; month: string; banks: Opt[] }) {
  const t = useTranslations('hr.payroll');
  return (
    <ActionForm action={preparePaymentAction} hidden={{ runId, month }} submit={t('preparePay')}>
      <Field label={t('fromBank')} htmlFor="pp-b"><Select id="pp-b" name="fromAccountId" required>{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
    </ActionForm>
  );
}

export function CheckPaymentForm({ runId, month }: { runId: string; month: string }) {
  const t = useTranslations('hr.payroll');
  return (
    <ActionForm action={checkPaymentAction} hidden={{ runId, month }} submit={t('checkPay')}>
      <Field label={t('reference')} htmlFor="cp-r"><Input id="cp-r" name="reference" minLength={4} required /></Field>
    </ActionForm>
  );
}
