'use client';
import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { IDLE } from '@/lib/action-state';
import { changePinAction } from '../actions';

export function PinForm({ starter }: { starter: boolean }) {
  const t = useTranslations('account');
  const [state, action] = useActionState(changePinAction, IDLE);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const pinProps = { type: 'password', inputMode: 'numeric', maxLength: 6, required: true } as const;
  return (
    <form action={action} className="space-y-4">
      <Field label={starter ? t('starterPin') : t('currentPin')} htmlFor="oldPin" error={fe.oldPin}>
        <Input id="oldPin" name="oldPin" autoComplete="current-password" aria-invalid={!!fe.oldPin} {...pinProps} />
      </Field>
      <Field label={t('newPin')} htmlFor="newPin" error={fe.newPin} hint={t('pinRules')}>
        <Input id="newPin" name="newPin" autoComplete="new-password" aria-invalid={!!fe.newPin} {...pinProps} />
      </Field>
      <Field label={t('confirmPin')} htmlFor="confirmPin" error={fe.confirmPin}>
        <Input id="confirmPin" name="confirmPin" autoComplete="new-password" aria-invalid={!!fe.confirmPin} {...pinProps} />
      </Field>
      {state.status === 'error' && !Object.keys(fe).length && <Alert tone="danger">{state.message}</Alert>}
      <SubmitButton className="w-full">{t('changePin')}</SubmitButton>
    </form>
  );
}
