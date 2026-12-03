'use client';
// Owner: Stage 4 track A. Camera capture for custody photos: each photo goes to POST /custody/photos (multipart: file,
// lotId, scopeId, idempotencyKey → { ok, key }) as soon as it is taken; the form carries only the returned keys (hidden
// inputs). No photo bytes or personal data reach the server action.
import { useId, useState, type ChangeEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Field } from '@mmgc/ui';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';

const MAX_BYTES = 10 * 1024 * 1024;

export function PhotoCapture({ lotId, scopeId, name = 'photoKeys', label, hint, max = 8, onChange }: {
  lotId: string;
  scopeId: string;
  name?: string;
  label: string;
  hint?: string;
  max?: number;
  onChange?: (count: number) => void;
}) {
  const t = useTranslations('custody.photos');
  const inputId = useId();
  const [keys, setKeys] = useState<string[]>([]);
  const [status, setStatus] = useState<{ kind: 'idle' } | { kind: 'uploading' } | { kind: 'error'; message: string }>({ kind: 'idle' });
  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])].slice(0, Math.max(0, max - keys.length));
    let next = keys;
    for (const file of files) {
      if (file.size > MAX_BYTES) { setStatus({ kind: 'error', message: t('tooLarge') }); break; }
      setStatus({ kind: 'uploading' });
      const fd = new FormData();
      fd.set('file', file);
      fd.set('lotId', lotId);
      fd.set('scopeId', scopeId);
      fd.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
      try {
        const res = await fetch('/custody/photos', { method: 'POST', body: fd, credentials: 'same-origin' });
        const body = (await res.json().catch(() => null)) as { ok?: boolean; key?: string; message?: string } | null;
        if (!res.ok || !body?.ok || !body.key) { setStatus({ kind: 'error', message: body?.message ?? t('failed') }); break; }
        next = [...next, body.key];
        setKeys(next);
        onChange?.(next.length);
        setStatus({ kind: 'idle' });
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
          onChange={pick}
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
