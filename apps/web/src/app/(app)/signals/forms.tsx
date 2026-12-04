'use client';
import { useTranslations } from 'next-intl';
import { Field, Input } from '@mmgc/ui';
import { ActionForm } from '../funding/forms';
import { dismissSignalAction, scanSignalsAction } from './actions';

export function DismissSignalForm({ id }: { id: string }) {
  const t = useTranslations('ai.signals');
  return (
    <ActionForm action={dismissSignalAction} hidden={{ id }} submit={t('dismiss')}>
      <Field label={t('reason')} htmlFor={`ds-${id}`}><Input id={`ds-${id}`} name="reason" minLength={5} required /></Field>
    </ActionForm>
  );
}

export function ScanSignalsForm() {
  const t = useTranslations('ai.signals');
  return <ActionForm action={scanSignalsAction} hidden={{}} submit={t('scan')} />;
}
