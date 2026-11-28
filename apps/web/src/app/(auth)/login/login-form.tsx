'use client';
import { useActionState, useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { IDLE } from '@/lib/action-state';
import { loginAction } from './actions';

const LAST_MOBILE = 'mmgc:lastMobile';

export function LoginForm({ next }: { next: string }) {
  const t = useTranslations('auth');
  const [state, action] = useActionState(loginAction, IDLE);
  const mobileRef = useRef<HTMLInputElement>(null);
  const pinRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const last = localStorage.getItem(LAST_MOBILE);
    if (last && mobileRef.current && !mobileRef.current.value) {
      mobileRef.current.value = last;
      pinRef.current?.focus();
    }
  }, []);

  return (
    <form
      action={(fd) => {
        localStorage.setItem(LAST_MOBILE, String(fd.get('mobile') ?? ''));
        action(fd);
      }}
      className="space-y-4"
    >
      <input type="hidden" name="next" value={next} />
      <Field label={t('mobile')} htmlFor="mobile">
        <Input ref={mobileRef} id="mobile" name="mobile" inputMode="tel" autoComplete="username" required />
      </Field>
      <Field label={t('pin')} htmlFor="pin">
        <Input
          ref={pinRef}
          id="pin"
          name="pin"
          type="password"
          inputMode="numeric"
          autoComplete="current-password"
          maxLength={6}
          required
        />
      </Field>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      <SubmitButton className="w-full" pendingText={t('signingIn')}>
        {t('signIn')}
      </SubmitButton>
      <p className="text-center text-xs text-muted">{t('forgotPin')}</p>
    </form>
  );
}
