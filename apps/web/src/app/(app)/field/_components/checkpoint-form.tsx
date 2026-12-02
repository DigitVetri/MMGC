'use client';
// Owner: Stage 4 track C. A checkpoint (DEPARTED / ARRIVED / PING) for every lot the runner carries, with the location
// the phone has (a checkpoint without a fix still records when — with an optional reason). Works without a signal.
import { useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Button } from '@mmgc/ui';
import { LocationStep, type LocationValue } from './location-step';

const KINDS = ['DEPARTED', 'PING', 'ARRIVED'] as const;
export type CheckpointKind = (typeof KINDS)[number];

export function CheckpointForm({ lotCount, rules, busy, onSubmit }: {
  lotCount: number;
  rules: { runnerLocation: null | { whenUnavailable: 'REFUSE' | 'ALLOW_WITH_REASON_AND_ALERT' } };
  busy: boolean;
  onSubmit: (kind: CheckpointKind, geo: Record<string, unknown>) => void;
}) {
  const t = useTranslations('field.checkpoint');
  const tl = useTranslations('field.location');
  const [kind, setKind] = useState<CheckpointKind | null>(null);
  const [location, setLocation] = useState<LocationValue>({ ok: false, message: null });
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!kind) return setError(t('kind'));
    if (!location.ok) return setError(location.message ?? tl('finding'));
    setError(null);
    onSubmit(kind, location.geo);
  };

  return (
    <form method="post" onSubmit={submit} className="space-y-5" noValidate>
      <p className="text-sm text-muted">{t('help', { count: lotCount })}</p>
      <fieldset className="grid gap-2 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-medium text-ink">{t('kind')}</legend>
        {KINDS.map((k) => (
          <label key={k} className="flex min-h-12 items-center gap-3 rounded-lg border border-line px-3 text-sm has-[:checked]:border-navy has-[:checked]:bg-navy-soft">
            <input type="radio" name="checkpoint-kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="size-5 accent-[var(--color-navy)]" />
            <span>{t(k)}</span>
          </label>
        ))}
      </fieldset>
      <LocationStep mode="CHECKPOINT" rule={rules.runnerLocation} onChange={setLocation} />
      {error && <Alert tone="danger">{error}</Alert>}
      <div className="sticky bottom-0 -mx-4 border-t border-line bg-surface px-4 py-3">
        <Button type="submit" disabled={busy} aria-busy={busy} className="w-full sm:w-auto">{t('record')}</Button>
      </div>
    </form>
  );
}
