'use client';
import { useRef, useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';

const MAX_BYTES = 20 * 1024 * 1024;

/** Sends the file to the upload route (server actions cap bodies at 1 MB) and opens the import it creates. */
export function UploadForm() {
  const t = useTranslations('import');
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const file = input.current?.files?.[0];
    if (!file) return setError(t('upload.chooseFile'));
    if (file.size > MAX_BYTES) return setError(t('upload.tooLarge'));
    setError(null);
    const fd = new FormData();
    fd.set('file', file);
    start(async () => {
      try {
        const res = await fetch('/admin/import/upload', { method: 'POST', body: fd, redirect: 'manual' });
        if (res.type === 'opaqueredirect' || res.status === 401) {
          setError(t('upload.signedOut'));
          return;
        }
        const state = (await res.json()) as { status: string; message?: string; data?: { batchId: string } };
        if (state.status === 'ok' && state.data) router.push(`/admin/import/${state.data.batchId}`);
        else setError(state.message ?? t('upload.failed'));
      } catch {
        setError(t('upload.failed'));
      }
    });
  };

  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4" encType="multipart/form-data">
      <Field label={t('upload.label')} htmlFor="import-file" hint={t('upload.hint')} error={error ?? undefined}>
        <Input
          ref={input} id="import-file" name="file" type="file" required
          accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
          className="min-h-11 py-2"
        />
      </Field>
      <SubmitButton pending={pending} pendingText={t('upload.uploading')}>{t('upload.submit')}</SubmitButton>
    </form>
  );
}
