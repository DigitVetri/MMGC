'use client';
import { useTranslations } from 'next-intl';
import { Field, Input } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import { cancelLinkAction, createLinkAction } from './actions';

export function CreateLinkForm({ staffEnters }: { staffEnters: boolean }) {
  const t = useTranslations('online');
  return (
    <ActionForm action={createLinkAction} hidden={{}} submit={t('makeLink')}>
      <Field label={t('loanNo')} htmlFor="lk-loan"><Input id="lk-loan" name="subHead" required maxLength={40} /></Field>
      {staffEnters && <Field label={t('amount')} htmlFor="lk-amt"><Input id="lk-amt" name="amount" inputMode="decimal" required /></Field>}
    </ActionForm>
  );
}

export function CancelLinkForm({ id }: { id: string }) {
  const t = useTranslations('online');
  return (
    <ActionForm action={cancelLinkAction} hidden={{ id }} submit={t('cancelLink')}>
      <Field label={t('reason')} htmlFor={`lc-${id}`}><Input id={`lc-${id}`} name="reason" required minLength={5} maxLength={300} /></Field>
    </ActionForm>
  );
}
