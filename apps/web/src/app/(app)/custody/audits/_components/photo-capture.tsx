'use client';
// Owner: Stage 4 track B. Camera capture for custody photos (audit weighs, opening registrations): each photo goes to
// track A's POST /custody/photos (multipart: file, lotId, scopeId, idempotencyKey → { ok, key }) before the form is
// sent; the form carries only the returned keys (hidden inputs). No photo bytes or personal data reach the action.
import { useId, useState, type ChangeEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Field } from '@mmgc/ui';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';

export function PhotoCapture({ lotId, scopeId, name = 'photoKeys', label, hint, max = 8 }: {
  lotId: string;
  scopeId: string;
  name?: string;
  label: string;
  hint?: string;
  max?: number;
}) {
  const t = useTranslations('audits.photos');
  const inputId = useId();
  const [keys, setKeys] = useState<string[]>([]);
  const [status, setStatus] = useState<{ kind: 'idle' } | { kind: 'uploading' } | { kind: 'error'; message: string }>({ kind: 'idle' });
  const onChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])].slice(0, Math.max(0, max - keys.length));
    for (const file of files) {
      setStatus({ kind: 'uploading' });
      const fd = new FormData();
      fd.set('file', file);
      fd.set('lotId', lotId);
      fd.set('scopeId', scopeId);
      fd.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
      try {
        const res = await fetch('/custody/photos', { method: 'POST', body: fd, credentials: 'same-origin' });
        const body = (await res.json().catch(() => null)) as { ok?: boolean; key?: string; message?: string } | null;
        if (res.ok && body?.ok && body.key) {
          setKeys((k) => [...k, body.key!]);
          setStatus({ kind: 'idle' });
        } else {
          setStatus({ kind: 'error', message: body?.message ?? t('failed') });
          break;
        }
      } catch {
        setStatus({ kind: 'error', message: t('failed') });
        break;
      }
    }
    e.target.value = '';
  };
  return (
    <Field label={label} htmlFor={inputId} hint={hint} error={status.kind === 'error' ? status.message : undefined}>
      <div>
        <input
          id={inputId}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture="environment"
          multiple
          disabled={keys.length >= max || status.kind === 'uploading'}
          onChange={onChange}
          className="block min-h-11 w-full text-sm text-ink file:mr-3 file:min-h-11 file:rounded-lg file:border file:border-line file:bg-sunken file:px-3 file:text-ink"
        />
        {keys.map((k) => <input key={k} type="hidden" name={name} value={k} />)}
        <p className="mt-1 text-xs" role="status">
          {status.kind === 'uploading' ? <span className="text-muted">{t('uploading')}</span>
            : keys.length > 0 ? <span className="text-ok">{t('taken', { count: keys.length })}</span> : null}
        </p>
      </div>
    </Field>
  );
}
