'use client';
import { useEffect, useState, useTransition } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { browserSupportsWebAuthn, startRegistration } from '@simplewebauthn/browser';
import { Alert, Button, Field, Input } from '@mmgc/ui';
import { IDLE } from '@/lib/action-state';
import { ConfirmButton } from '@/components/confirm-button';
import { useFormAction } from '@/components/use-form-action';
import { finishPasskeyRegistrationAction, removePasskeyAction, startPasskeyRegistrationAction } from './actions';

export function Passkeys({ items }: { items: { id: string; deviceName: string; lastUsedAt: string | null }[] }) {
  const t = useTranslations('account');
  const ts = useTranslations('security');
  const tc = useTranslations('common');
  const format = useFormatter();
  const [supported, setSupported] = useState(true);
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const remove = useFormAction(removePasskeyAction, IDLE);
  const removed = remove.state;
  useEffect(() => setSupported(browserSupportsWebAuthn()), []);

  const add = () =>
    startTransition(async () => {
      setMsg(null);
      // An empty PIN never reaches the server, so it cannot count towards the lock.
      if (!/^\d{4,6}$/.test(pin)) {
        setMsg({ tone: 'danger', text: ts('passkeyPinNeeded') });
        return;
      }
      try {
        const started = await startPasskeyRegistrationAction(pin);
        setPin('');
        if (started.status !== 'ok' || !started.data) {
          setMsg({ tone: 'danger', text: started.status === 'error' ? started.message : t('passkeyFailed') });
          return;
        }
        const response = await startRegistration({ optionsJSON: started.data.options });
        const r = await finishPasskeyRegistrationAction(response, name);
        setMsg(r.status === 'error' ? { tone: 'danger', text: r.message } : { tone: 'ok', text: t('passkeyAdded') });
        if (r.status === 'ok') setName('');
      } catch (e) {
        const n = e instanceof Error ? e.name : '';
        const text = n === 'NotAllowedError' || n === 'AbortError'
          ? t('passkeyCancelled')
          : n === 'InvalidStateError' ? t('deviceAlreadyAdded') : t('passkeyUnsupported');
        setMsg({ tone: 'danger', text });
      }
    });

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">{t('passkeysIntro')}</p>
      {items.length === 0 ? (
        <p className="text-sm text-muted">{t('noPasskeys')}</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {items.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div>
                <p className="font-medium">{p.deviceName}</p>
                <p className="text-xs text-muted">{p.lastUsedAt ? t('lastUsed', { when: format.relativeTime(new Date(p.lastUsedAt)) }) : t('neverUsed')}</p>
              </div>
              <form method="post" onSubmit={remove.onSubmit}>
                <input type="hidden" name="id" value={p.id} />
                <ConfirmButton
                  label={t('removePasskey')} ariaLabel={t('removePasskeyNamed', { name: p.deviceName })}
                  confirmLabel={t('removePasskeyConfirm')} cancelLabel={tc('cancel')} resetKey={p.id} pending={remove.pending}
                />
              </form>
            </li>
          ))}
        </ul>
      )}
      {removed.status === 'ok' && <Alert tone="ok">{removed.message}</Alert>}
      {removed.status === 'error' && <Alert tone="danger">{removed.message}</Alert>}
      {supported ? (
        <div className="flex flex-wrap items-end gap-3">
          <Field label={t('deviceName')} htmlFor="pk-name" className="flex-1">
            <Input id="pk-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('devicePlaceholder')} />
          </Field>
          <Field label={ts('passkeyPin')} htmlFor="pk-pin" hint={ts('passkeyPinHint')} className="w-40">
            <Input
              id="pk-pin" type="password" inputMode="numeric" autoComplete="current-password" maxLength={6}
              value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
          <Button onClick={add} disabled={pending}>{pending ? tc('saving') : t('addPasskey')}</Button>
        </div>
      ) : (
        <Alert tone="info">{t('passkeyUnsupported')}</Alert>
      )}
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
    </div>
  );
}
