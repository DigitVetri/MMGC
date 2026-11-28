'use client';
import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { IDLE } from '@/lib/action-state';
import { beginTotpAction, confirmTotpAction } from '../actions';

export function TotpSetup() {
  const t = useTranslations('account');
  const [begin, beginAction] = useActionState(beginTotpAction, IDLE);
  const [confirm, confirmAction] = useActionState(confirmTotpAction, IDLE);
  const data = begin.status === 'ok' ? begin.data : undefined;
  return (
    <div className="space-y-5">
      <ol className="space-y-1 text-sm text-ink">
        <li>{t('totpStep1')}</li>
        <li>{t('totpStep2')}</li>
        <li>{t('totpStep3')}</li>
      </ol>
      {!data && (
        <form action={beginAction}>
          <SubmitButton className="w-full">{t('showQr')}</SubmitButton>
        </form>
      )}
      {begin.status === 'error' && <Alert tone="danger">{begin.message}</Alert>}
      {data && (
        <>
          <div className="flex flex-col items-center gap-3 rounded-xl border border-line bg-surface p-4">
            <img src={data.qr} alt={t('qrAlt')} width={200} height={200} className="rounded bg-white p-2" />
            <div className="text-center">
              <p className="text-xs text-muted">{t('secretLabel')}</p>
              <code data-testid="totp-secret" className="break-all font-mono text-sm tracking-wider">
                {data.secret}
              </code>
            </div>
          </div>
          <form action={confirmAction} className="space-y-4">
            <Field label={t('codeLabel')} htmlFor="code">
              <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus />
            </Field>
            {confirm.status === 'error' && <Alert tone="danger">{confirm.message}</Alert>}
            <SubmitButton className="w-full">{t('turnOn')}</SubmitButton>
          </form>
        </>
      )}
    </div>
  );
}
