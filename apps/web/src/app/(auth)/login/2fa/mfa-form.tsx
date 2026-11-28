'use client';
import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { IDLE } from '@/lib/action-state';
import { logoutAction, verifyMfaAction } from '../actions';

export function MfaForm() {
  const t = useTranslations('auth');
  const [state, action] = useActionState(verifyMfaAction, IDLE);
  return (
    <div className="space-y-4">
      <form action={action} className="space-y-4">
        <Field label={t('code')} htmlFor="code">
          <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="\d{6}" required autoFocus />
        </Field>
        {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
        <SubmitButton className="w-full">{t('verify')}</SubmitButton>
      </form>
      <form action={logoutAction}>
        <button type="submit" className="w-full text-center text-sm text-accent underline-offset-4 hover:underline">
          {t('otherAccount')}
        </button>
      </form>
    </div>
  );
}
