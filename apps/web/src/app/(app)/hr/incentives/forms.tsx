'use client';
import { useTranslations } from 'next-intl';
import { Field, Input } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import { advanceIncentivesAction, changeIncentiveAction, prepareIncentivesAction } from './actions';

export function PrepareIncentivesForm({ max }: { max: string }) {
  const t = useTranslations('hr.incentives');
  return (
    <ActionForm action={prepareIncentivesAction} hidden={{}} submit={t('prepare')}>
      <Field label={t('month')} htmlFor="pi-m"><Input id="pi-m" name="month" type="month" max={max} required /></Field>
    </ActionForm>
  );
}

export function AdvanceIncentivesForm({ listId, step }: { listId: string; step: 'review' | 'approve' }) {
  const t = useTranslations('hr.incentives');
  return <ActionForm action={advanceIncentivesAction} hidden={{ listId, step }} submit={t(step)} />;
}

export function ChangeIncentiveForm({ lineId }: { lineId: string }) {
  const t = useTranslations('hr.incentives');
  return (
    <details><summary className="cursor-pointer text-xs">{t('change')}</summary>
      <ActionForm action={changeIncentiveAction} hidden={{ lineId }} submit={t('change')}>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label={t('rupees')} htmlFor={`ci-r-${lineId}`}><Input id={`ci-r-${lineId}`} name="rupees" inputMode="decimal" required /></Field>
          <Field label={t('reason')} htmlFor={`ci-w-${lineId}`}><Input id={`ci-w-${lineId}`} name="reason" minLength={5} required /></Field>
        </div>
      </ActionForm>
    </details>
  );
}
