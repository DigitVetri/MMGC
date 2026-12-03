'use client';
// Owner: Stage 4 track A. The phone's location for a leg with a person carrying the gold (PDF §9.3), sent as the hidden
// `geo` field (geoSchema JSON). Asked for on mount when the leg needs it. Without a position, custody.runnerLocation
// decides: REFUSE → the step cannot be confirmed; ALLOW_WITH_REASON_AND_ALERT → the person says why and the OH is told;
// unset → the MD must choose first (the server refuses with the same message).
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Input } from '@mmgc/ui';

type Fix = { kind: 'getting' } | { kind: 'ok'; lat: number; lng: number; accuracyM: number | null } | { kind: 'failed'; status: 'DENIED' | 'UNAVAILABLE' };
export type RunnerLocationRule = 'REFUSE' | 'ALLOW_WITH_REASON_AND_ALERT' | null;

export function GeoField({ required, rule }: { required: boolean; rule: RunnerLocationRule }) {
  const t = useTranslations('custody.geo');
  const reasonId = useId();
  const [fix, setFix] = useState<Fix>({ kind: 'getting' });
  const [reason, setReason] = useState('');
  const locate = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) { setFix({ kind: 'failed', status: 'UNAVAILABLE' }); return; }
    setFix({ kind: 'getting' });
    navigator.geolocation.getCurrentPosition(
      (p) => setFix({ kind: 'ok', lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: Number.isFinite(p.coords.accuracy) ? Math.round(p.coords.accuracy) : null }),
      (e) => setFix({ kind: 'failed', status: e.code === e.PERMISSION_DENIED ? 'DENIED' : 'UNAVAILABLE' }),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  }, []);
  useEffect(() => { if (required) locate(); }, [required, locate]);
  if (!required) return <input type="hidden" name="geo" value={JSON.stringify({ status: 'NOT_REQUIRED' })} />;
  const value = fix.kind === 'ok'
    ? { status: 'OK', lat: fix.lat, lng: fix.lng, accuracyM: fix.accuracyM }
    : { status: fix.kind === 'failed' ? fix.status : 'UNAVAILABLE', reason: reason.trim() || null };
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-ink">{t('label')}</legend>
      <p className="text-xs text-muted">{t('hint')}</p>
      <input type="hidden" name="geo" value={JSON.stringify(value)} />
      {fix.kind === 'getting' && <p className="text-sm text-muted" role="status">{t('getting')}</p>}
      {fix.kind === 'ok' && (
        <p className="text-sm text-ok" role="status">{fix.accuracyM !== null ? t('ok', { accuracy: fix.accuracyM }) : t('okNoAccuracy')}</p>
      )}
      {fix.kind === 'failed' && (
        <div className="space-y-2">
          <Alert tone="warn">{fix.status === 'DENIED' ? t('denied') : t('unavailable')}</Alert>
          {rule === null && <Alert tone="danger">{t('settingUnset')}</Alert>}
          {rule === 'REFUSE' && <p className="text-sm text-danger">{t('refuse')}</p>}
          {rule === 'ALLOW_WITH_REASON_AND_ALERT' && (
            <Field label={t('reason')} htmlFor={reasonId} hint={t('reasonHint')}>
              <Input id={reasonId} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
            </Field>
          )}
          <Button variant="secondary" onClick={locate}>{t('retry')}</Button>
        </div>
      )}
    </fieldset>
  );
}
