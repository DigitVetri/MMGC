'use client';
import { useTranslations } from 'next-intl';
import { Field, Input, Select, Textarea } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import { applyLeaveAction, cancelLeaveAction, creditYearAction, decideLeaveAction, openingLeaveAction } from './actions';

type T = { code: string; name: string };

export function ApplyLeaveForm({ types, today }: { types: T[]; today: string }) {
  const t = useTranslations('hr.leave');
  return (
    <ActionForm action={applyLeaveAction} hidden={{}} submit={t('apply')}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('type')} htmlFor="al-t"><Select id="al-t" name="typeCode" required>{types.map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</Select></Field>
        <Field label={t('from')} htmlFor="al-f"><Input id="al-f" name="fromDate" type="date" min={today} required /></Field>
        <Field label={t('to')} htmlFor="al-o"><Input id="al-o" name="toDate" type="date" min={today} /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="halfDay" />{t('halfDay')}</label>
      <Field label={t('reason')} htmlFor="al-r"><Textarea id="al-r" name="reason" rows={2} minLength={3} required /></Field>
    </ActionForm>
  );
}

export function DecideLeaveForm({ requestId }: { requestId: string }) {
  const t = useTranslations('hr.leave');
  return (
    <div className="flex flex-wrap gap-2">
      <ActionForm action={decideLeaveAction} hidden={{ requestId, decision: 'APPROVE' }} submit={t('approve')} />
      <details><summary className="cursor-pointer text-xs">{t('reject')}</summary>
        <ActionForm action={decideLeaveAction} hidden={{ requestId, decision: 'REJECT' }} submit={t('reject')} variant="danger">
          <Field label={t('why')} htmlFor={`dl-${requestId}`}><Input id={`dl-${requestId}`} name="note" minLength={3} required /></Field>
        </ActionForm>
      </details>
    </div>
  );
}

export function CancelLeaveForm({ requestId }: { requestId: string }) {
  const t = useTranslations('hr.leave');
  return <ActionForm action={cancelLeaveAction} hidden={{ requestId }} submit={t('cancel')} variant="danger" />;
}

export function CreditYearForm({ year }: { year: number }) {
  const t = useTranslations('hr.leave');
  return (
    <ActionForm action={creditYearAction} hidden={{}} submit={t('credit')}>
      <Field label={t('year')} htmlFor="cy-y"><Input id="cy-y" name="year" inputMode="numeric" defaultValue={String(year)} required /></Field>
    </ActionForm>
  );
}

export function OpeningLeaveForm({ people, types }: { people: { id: string; name: string }[]; types: T[] }) {
  const t = useTranslations('hr.leave');
  return (
    <details><summary className="cursor-pointer text-sm font-medium">{t('opening')}</summary>
      <ActionForm action={openingLeaveAction} hidden={{}} submit={t('save')}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t('person')} htmlFor="ol-p"><Select id="ol-p" name="employeeId" required>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          <Field label={t('type')} htmlFor="ol-t"><Select id="ol-t" name="typeCode" required>{types.map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</Select></Field>
          <Field label={t('days')} htmlFor="ol-d"><Input id="ol-d" name="days" inputMode="decimal" required /></Field>
        </div>
        <Field label={t('source')} htmlFor="ol-n"><Input id="ol-n" name="note" minLength={3} required /></Field>
      </ActionForm>
    </details>
  );
}
