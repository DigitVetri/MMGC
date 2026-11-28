'use client';
import { useEffect, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import { Alert, Button } from '@mmgc/ui';
import { finishPasskeyLoginAction, startPasskeyLoginAction } from './actions';

export function PasskeyButton() {
  const t = useTranslations('auth');
  const [supported, setSupported] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  useEffect(() => setSupported(browserSupportsWebAuthn()), []);
  if (!supported) return null;
  const run = () =>
    startTransition(async () => {
      setError(null);
      try {
        const started = await startPasskeyLoginAction();
        if (!started.ok) {
          setError(started.message);
          return;
        }
        const response = await startAuthentication({ optionsJSON: started.options });
        const r = await finishPasskeyLoginAction(started.challengeId, response);
        if (r?.status === 'error') setError(r.message);
      } catch {
        setError(t('passkeyFailed'));
      }
    });
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 text-xs text-muted"><span className="h-px flex-1 bg-line" />{t('orUsePasskey')}<span className="h-px flex-1 bg-line" /></div>
      <Button variant="secondary" className="w-full" onClick={run} disabled={pending}>{t('passkeySignIn')}</Button>
      {error && <Alert tone="danger">{error}</Alert>}
    </div>
  );
}
