'use client';
// Owner: Stage 4 track C. The runner receives gold handed over at a counter / locker (the runner's own step, so it can be
// recorded without a signal — Q9 (a)): re-weigh the whole lot (gross, grams with 3 decimals), photograph it, say if it
// looks different, the location, then a two-step confirm. A live readout compares the weight with the reference; a
// difference beyond the MD's tolerance (0 mg while unset) freezes the lot when the receipt reaches the server.
import { useId, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { formatGrams } from '@mmgc/domain';
import { Alert, Field, Input } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { PHOTO_MAX_BYTES, PHOTO_TYPES } from '@/lib/offline/queue';
import { weighedDifference, type FieldSnapshot } from '../_lib/snapshot';
import { LocationStep, type LocationValue } from './location-step';

export const MAX_PHOTOS = 8;
const NOTE_MIN = 3;

export interface ReceiveDraft {
  payload: Record<string, unknown>;
  photos: File[];
}

export function ReceiveForm({ handover, rules, busy, onSubmit }: {
  handover: FieldSnapshot['toReceive'][number];
  rules: FieldSnapshot['rules'];
  busy: boolean;
  onSubmit: (d: ReceiveDraft) => void;
}) {
  const t = useTranslations('field.receive');
  const tf = useTranslations('field');
  const id = useId();
  const [weight, setWeight] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [mismatch, setMismatch] = useState(false);
  const [note, setNote] = useState('');
  const [location, setLocation] = useState<LocationValue>({ ok: false, message: null });
  const [error, setError] = useState<string | null>(null);
  const diff = weighedDifference(weight, handover.referenceGrossMg);
  const beyond = diff !== null && Math.abs(diff) > rules.weightToleranceMg;

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (diff === null) return setError(t('errors.weight'));
    if (!photos.length) return setError(t('errors.noPhoto'));
    if (photos.length > MAX_PHOTOS) return setError(t('errors.tooManyPhotos'));
    if (photos.some((p) => !(PHOTO_TYPES as readonly string[]).includes(p.type))) return setError(t('errors.photoType'));
    if (photos.some((p) => p.size > PHOTO_MAX_BYTES)) return setError(t('errors.photoTooLarge'));
    if (mismatch && note.trim().length < NOTE_MIN) return setError(t('errors.mismatchNote'));
    if (!location.ok) return setError(location.message ?? tf('location.finding'));
    setError(null);
    onSubmit({
      payload: {
        handoverId: handover.handoverId, weighedGrossGrams: weight.trim(), photoMismatch: mismatch,
        photoMismatchNote: mismatch ? note.trim() : null, geo: location.geo,
      },
      photos,
    });
  };

  const from = handover.fromLocationName ? `${handover.fromLocationName}${handover.fromBranchName ? ` — ${handover.fromBranchName}` : ''}` : handover.fromStaffName;
  return (
    <form method="post" onSubmit={submit} className="space-y-5" noValidate>
      <div className="space-y-1 text-sm">
        <p className="text-muted">{t('from', { ref: handover.ref, from })}</p>
        <p className="tabular-nums text-ink">{t('reference', { gross: formatGrams(handover.referenceGrossMg), net: formatGrams(handover.referenceNetMg) })}</p>
        {!rules.toleranceSet && <Alert tone="warn">{tf('toleranceUnset')}</Alert>}
      </div>
      <Field label={t('weight')} htmlFor={`${id}-w`} hint={t('weightHint')}>
        <Input
          id={`${id}-w`} name="weight" inputMode="decimal" autoComplete="off" value={weight} onChange={(e) => setWeight(e.target.value)}
          className="h-14 text-2xl tabular-nums"
        />
      </Field>
      <p role="status" aria-live="polite" className={`text-base font-medium tabular-nums ${beyond ? 'text-danger' : 'text-ink'}`}>
        {diff === null ? ' ' : diff === 0 ? t('matches') : t(diff > 0 ? 'heavier' : 'lighter', { diff: formatGrams(Math.abs(diff)) })}
      </p>
      {beyond && <Alert tone="danger">{t('freezes', { tolerance: formatGrams(rules.weightToleranceMg) })}</Alert>}
      <Field label={t('photos')} htmlFor={`${id}-p`} hint={t('photosHint')}>
        <input
          id={`${id}-p`} type="file" accept={PHOTO_TYPES.join(',')} capture="environment" multiple
          onChange={(e) => setPhotos(Array.from(e.target.files ?? []))}
          className="block min-h-11 w-full text-sm file:mr-3 file:h-11 file:rounded-lg file:border file:border-line file:bg-surface file:px-4 file:text-ink"
        />
      </Field>
      <p className="text-sm text-muted">{t('photoCount', { count: photos.length })}</p>
      <label className="flex min-h-11 items-start gap-3 text-sm">
        <input type="checkbox" checked={mismatch} onChange={(e) => setMismatch(e.target.checked)} className="mt-1 size-5 accent-[var(--color-navy)]" />
        <span>{t('mismatch')}</span>
      </label>
      {mismatch && (
        <Field label={t('mismatchNote')} htmlFor={`${id}-n`}>
          <Input id={`${id}-n`} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} className="h-12 text-base" />
        </Field>
      )}
      <LocationStep mode="LEG" rule={rules.runnerLocation} onChange={setLocation} />
      {error && <Alert tone="danger">{error}</Alert>}
      <div className="sticky bottom-0 -mx-4 border-t border-line bg-surface px-4 py-3">
        <ConfirmButton label={t('confirm')} confirmLabel={t('confirmAgain')} cancelLabel={tf('cancel')} variant="primary" pending={busy} resetKey={handover.handoverId} />
      </div>
    </form>
  );
}
