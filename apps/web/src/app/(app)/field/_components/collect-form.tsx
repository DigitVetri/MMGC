'use client';
// Owner: Stage 5 track C. The runner collects a takeover's gold from the other lender, with or without a signal: weigh the
// whole lot (gross, grams with 3 decimals), photograph it, say if it was weighed outside the lender's office, the
// location, then a two-step confirm. The step is queued (Stage 4) and recorded when the phone has a signal; a difference
// beyond the MD's collection tolerance freezes the lot there and asks for approval.
import { useId, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { formatGrams, parseGramsStrict } from '@mmgc/domain';
import { Alert, Field, Input } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { PHOTO_MAX_BYTES, PHOTO_TYPES } from '@/lib/offline/queue';
import { weighedDifference, type FieldSnapshot } from '../_lib/snapshot';
import { LocationStep, type LocationValue } from './location-step';
import { MAX_PHOTOS } from './receive-form';

export interface CollectDraft {
  payload: Record<string, unknown>;
  lotId: string;
  photos: File[];
}

export function CollectForm({ collection, rules, busy, onSubmit }: {
  collection: NonNullable<FieldSnapshot['collections']>[number];
  rules: FieldSnapshot['rules'];
  busy: boolean;
  onSubmit: (d: CollectDraft) => void;
}) {
  const t = useTranslations('field.collect');
  const tr = useTranslations('field.receive');
  const tf = useTranslations('field');
  const id = useId();
  // The lot id is made here: the photos are stored under it before the step reaches the server.
  const [lotId] = useState(() => crypto.randomUUID());
  const [weight, setWeight] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [outside, setOutside] = useState(false);
  const [location, setLocation] = useState<LocationValue>({ ok: false, message: null });
  const [error, setError] = useState<string | null>(null);
  const diff = collection.expectedGrossMg > 0 ? weighedDifference(weight, collection.expectedGrossMg) : null;
  const beyond = diff !== null && collection.toleranceMg !== null && Math.abs(diff) > collection.toleranceMg;

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    let mg: number;
    try { mg = parseGramsStrict(weight.trim()); } catch { return setError(tr('errors.weight')); }
    if (mg <= 0) return setError(tr('errors.weight'));
    if (!photos.length) return setError(tr('errors.noPhoto'));
    if (photos.length > MAX_PHOTOS) return setError(tr('errors.tooManyPhotos'));
    if (photos.some((p) => !(PHOTO_TYPES as readonly string[]).includes(p.type))) return setError(tr('errors.photoType'));
    if (photos.some((p) => p.size > PHOTO_MAX_BYTES)) return setError(tr('errors.photoTooLarge'));
    if (!location.ok) return setError(location.message ?? tf('location.finding'));
    setError(null);
    onSubmit({ payload: { takeoverId: collection.takeoverId, lotId, weighedGrossMg: mg, weighedOutside: outside, geo: location.geo }, lotId, photos });
  };

  return (
    <form method="post" onSubmit={submit} className="space-y-5" noValidate>
      <ul className="space-y-1 text-sm">
        {collection.lenders.map((l, i) => (
          <li key={i} className="text-ink">
            <span className="font-medium">{l.name}</span>{l.branchName ? ` — ${l.branchName}` : ''}{l.town ? `, ${l.town}` : ''}
            <span className="text-muted"> · {t('loanNo', { no: l.loanNo })}</span>
            {l.phone && <> · <a className="underline" href={`tel:${l.phone}`}>{l.phone}</a></>}
          </li>
        ))}
      </ul>
      <p className="text-sm tabular-nums text-ink">
        {collection.expectedGrossMg > 0 ? t('expected', { gross: formatGrams(collection.expectedGrossMg) }) : t('noExpected')}
      </p>
      <Field label={tr('weight')} htmlFor={`${id}-w`} hint={tr('weightHint')}>
        <Input id={`${id}-w`} name="weight" inputMode="decimal" autoComplete="off" value={weight} onChange={(e) => setWeight(e.target.value)} className="h-14 text-2xl tabular-nums" />
      </Field>
      <p role="status" aria-live="polite" className={`text-base font-medium tabular-nums ${beyond ? 'text-danger' : 'text-ink'}`}>
        {diff === null ? ' ' : diff === 0 ? tr('matches') : tr(diff > 0 ? 'heavier' : 'lighter', { diff: formatGrams(Math.abs(diff)) })}
      </p>
      {beyond && collection.toleranceMg !== null && <Alert tone="danger">{t('freezes', { tolerance: formatGrams(collection.toleranceMg) })}</Alert>}
      {collection.toleranceMg === null && <Alert tone="warn">{t('toleranceUnset')}</Alert>}
      <Field label={tr('photos')} htmlFor={`${id}-p`} hint={tr('photosHint')}>
        <input
          id={`${id}-p`} type="file" accept={PHOTO_TYPES.join(',')} capture="environment" multiple
          onChange={(e) => setPhotos(Array.from(e.target.files ?? []))}
          className="block min-h-11 w-full text-sm file:mr-3 file:h-11 file:rounded-lg file:border file:border-line file:bg-surface file:px-4 file:text-ink"
        />
      </Field>
      <p className="text-sm text-muted">{tr('photoCount', { count: photos.length })}</p>
      <label className="flex min-h-11 items-start gap-3 text-sm">
        <input type="checkbox" checked={outside} onChange={(e) => setOutside(e.target.checked)} className="mt-1 size-5 accent-[var(--color-navy)]" />
        <span>{t('outside')}</span>
      </label>
      <LocationStep mode="LEG" rule={rules.runnerLocation} onChange={setLocation} />
      {error && <Alert tone="danger">{error}</Alert>}
      <div className="sticky bottom-0 -mx-4 border-t border-line bg-surface px-4 py-3">
        <ConfirmButton label={t('confirm')} confirmLabel={t('confirmAgain')} cancelLabel={tf('cancel')} variant="primary" pending={busy} resetKey={collection.takeoverId} />
      </div>
    </form>
  );
}
