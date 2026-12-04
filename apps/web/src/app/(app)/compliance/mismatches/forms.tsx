'use client';
import { useTranslations } from 'next-intl';
import { Field, Input } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import { clearMismatchAction } from './actions';

export function ClearMismatchForm({ customerId }: { customerId: string }) {
  const t = useTranslations('ai.checks');
  return (
    <ActionForm action={clearMismatchAction} hidden={{ customerId }} submit={t('clear')}>
      <Field label={t('clearReason')} htmlFor={`cm-${customerId}`}><Input id={`cm-${customerId}`} name="reason" minLength={5} required /></Field>
    </ActionForm>
  );
}
