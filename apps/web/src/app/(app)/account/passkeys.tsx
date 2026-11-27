'use client';
import { useEffect, useState, useTransition } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { browserSupportsWebAuthn, startRegistration } from '@simplewebauthn/browser';
import { Alert, Button, Field, Input } from '@mmgc/ui';
import { IDLE } from '@/lib/action-state';
import { useFormAction } from '@/components/use-form-action';
import { finishPasskeyRegistrationAction, removePasskeyAction, startPasskeyRegistrationAction } from './actions';

export function Passkeys({ items }: { items: { id: string; deviceName: string; lastUsedAt: string | null }[] }) {
  const t = useTranslations('account');
  const tc = useTranslations('common');
  const format = useFormatter();
  const [supported, setSupported] = useState(true);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const remove = useFormAction(removePasskeyAction, IDLE);
  const removed = remove.state;
  useEffect(() => setSupported(browserSupportsWebAuthn()), []);

  const add = () =>
    startTransition(async () => {
      setMsg(null);
      try {
        const options = await startPasskeyRegistrationAction();
        const response = await startRegistration({ optionsJSON: options });
        const r = await finishPasskeyRegistrationAction(response, name);
        setMsg(r.status === 'error' ? { tone: 'danger', text: r.message } : { tone: 'ok', text: t('passkeyAdded') });
        if (r.status === 'ok') setName('');
      } catch {
        setMsg({ tone: 'danger', text: t('passkeyUnsupported') });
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
                <Button type="submit" variant="ghost" size="sm" disabled={remove.pending}>{t('removePasskey')}</Button>
              </form>
            </li>
          ))}
        </ul>
      )}
      {removed.status === 'ok' && <Alert tone="ok">{removed.message}</Alert>}
      {supported ? (
        <div className="flex flex-wrap items-end gap-3">
          <Field label={t('deviceName')} htmlFor="pk-name" className="flex-1">
            <Input id="pk-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('devicePlaceholder')} />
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
