'use client';
// Owner: Stage 4 track C. The location part of a runner step. It looks for a fix when it opens; without one, the MD's
// custody.runnerLocation rule decides (Q10): REFUSE → the step cannot go ahead; ALLOW_WITH_REASON_AND_ALERT → the runner
// types why (at least 3 characters) and the OH is told; not set yet → runner legs wait for the MD. A checkpoint always
// records what it has (a fix, or "no location" with an optional reason).
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { RunnerLocationSetting } from '@mmgc/domain';
import { Alert, Button, Field, Input } from '@mmgc/ui';
import { currentPosition, geoInput, type PhoneGeo } from '@/lib/offline/geo';

export const LOCATION_REASON_MIN = 3;

/** What the step sends as `geo`, or the reason it cannot go ahead (shown by the form). */
export type LocationValue = { ok: true; geo: Record<string, unknown> } | { ok: false; message: string | null };

export function LocationStep({ mode, rule, onChange }: {
  /** LEG: a delivery or a receipt (the MD's rule applies). CHECKPOINT: always recorded. */
  mode: 'LEG' | 'CHECKPOINT';
  rule: RunnerLocationSetting | null;
  onChange: (v: LocationValue) => void;
}) {
  const t = useTranslations('field.location');
  const id = useId();
  const [geo, setGeo] = useState<PhoneGeo | null>(null);
  const [reason, setReason] = useState('');

  const find = useCallback(() => {
    setGeo(null);
    void currentPosition().then(setGeo);
  }, []);
  useEffect(() => { find(); }, [find]);

  useEffect(() => {
    if (!geo) { onChange({ ok: false, message: null }); return; }
    if (geo.status === 'OK' || mode === 'CHECKPOINT') { onChange({ ok: true, geo: geoInput(geo, reason) }); return; }
    if (!rule) { onChange({ ok: false, message: t('notSet') }); return; }
    if (rule.whenUnavailable === 'REFUSE') { onChange({ ok: false, message: t('refused') }); return; }
    onChange(reason.trim().length >= LOCATION_REASON_MIN ? { ok: true, geo: geoInput(geo, reason) } : { ok: false, message: t('reasonShort') });
  }, [geo, reason, mode, rule, onChange, t]);

  const askReason = geo !== null && geo.status !== 'OK' && (mode === 'CHECKPOINT' || rule?.whenUnavailable === 'ALLOW_WITH_REASON_AND_ALERT');
  return (
    <fieldset className="space-y-2" aria-live="polite">
      <legend className="text-sm font-medium text-ink">{t('title')}</legend>
      {geo === null && <p className="text-sm text-muted">{t('finding')}</p>}
      {geo?.status === 'OK' && <p className="text-sm text-ok">{geo.accuracyM !== null ? t('found', { accuracy: geo.accuracyM }) : t('foundNoAccuracy')}</p>}
      {geo !== null && geo.status !== 'OK' && (
        <div className="space-y-2">
          <p className="text-sm text-warn-ink">{geo.status === 'DENIED' ? t('denied') : t('unavailable')}</p>
          {mode === 'LEG' && !rule && <Alert tone="warn">{t('notSet')}</Alert>}
          {mode === 'LEG' && rule?.whenUnavailable === 'REFUSE' && <Alert tone="warn">{t('refused')}</Alert>}
          {askReason && (
            <Field label={mode === 'CHECKPOINT' ? t('checkpointReason') : t('reason')} htmlFor={`${id}-reason`} hint={mode === 'LEG' ? t('reasonHint') : undefined}>
              <Input id={`${id}-reason`} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} className="h-12 text-base" />
            </Field>
          )}
          <Button variant="secondary" onClick={find}>{t('retry')}</Button>
        </div>
      )}
    </fieldset>
  );
}
