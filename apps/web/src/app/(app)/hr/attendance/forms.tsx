'use client';
// Stage 9 · B: the punch (selfie first, then location) and the HR / head forms.
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Field, Input, Select } from '@mmgc/ui';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';
import { ActionForm } from '../../funding/forms';
import { branchLocationAction, decideOutsideAction, lockMonthAction, punchAction } from './actions';

type Loc = { k: 'wait' } | { k: 'ok'; lat: number; lng: number; acc: number } | { k: 'err'; m: string };
type Shot = { k: 'idle' | 'busy' } | { k: 'ok'; key: string; at: string; id: string } | { k: 'err'; m: string };

export function PunchForm({ kind }: { kind: 'IN' | 'OUT' }) {
  const t = useTranslations('hr.attendance');
  const [loc, setLoc] = useState<Loc>({ k: 'wait' });
  const [shot, setShot] = useState<Shot>({ k: 'idle' });
  const locate = () => {
    setLoc({ k: 'wait' });
    if (!('geolocation' in navigator)) { setLoc({ k: 'err', m: t('noLocation') }); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => setLoc({ k: 'ok', lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy) }),
      () => setLoc({ k: 'err', m: t('noLocation') }), { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  };
  useEffect(locate, []); // eslint-disable-line react-hooks/exhaustive-deps
  const onPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setShot({ k: 'busy' });
    const body = new FormData();
    body.set('file', file, file.name);
    body.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
    try {
      const res = await fetch('/hr/files', { method: 'POST', body, credentials: 'same-origin' });
      const j = (await res.json().catch(() => null)) as { ok?: boolean; fileKey?: string; message?: string } | null;
      setShot(res.ok && j?.ok && j.fileKey ? { k: 'ok', key: j.fileKey, at: new Date().toISOString(), id: newIdempotencyKey() } : { k: 'err', m: j?.message ?? t('photoFailed') });
    } catch {
      setShot({ k: 'err', m: t('photoFailed') });
    }
  };
  const ready = loc.k === 'ok' && shot.k === 'ok';
  return (
    <ActionForm
      action={punchAction}
      hidden={{
        kind, photoKey: shot.k === 'ok' ? shot.key : '', deviceAt: shot.k === 'ok' ? shot.at : '', clientEventId: shot.k === 'ok' ? shot.id : '',
        latitude: loc.k === 'ok' ? String(loc.lat) : '', longitude: loc.k === 'ok' ? String(loc.lng) : '', accuracyM: loc.k === 'ok' ? String(loc.acc) : '',
      }}
      submit={kind === 'IN' ? t('checkIn') : t('checkOut')}
    >
      <p className="text-sm" role="status">
        {loc.k === 'wait' ? t('locating') : loc.k === 'ok' ? t('located', { acc: String(loc.acc) }) : <span className="text-danger">{loc.m} <button type="button" className="underline" onClick={locate}>{t('retry')}</button></span>}
      </p>
      <Field label={t('selfie')} htmlFor={`sf-${kind}`} error={shot.k === 'err' ? shot.m : undefined}>
        <input id={`sf-${kind}`} type="file" accept="image/*" capture="user" onChange={onPhoto} disabled={shot.k === 'busy'} className="block min-h-11 text-sm" />
      </Field>
      {shot.k === 'busy' && <p className="text-xs text-muted" role="status">{t('uploading')}</p>}
      <Field label={t('outsideReason')} htmlFor={`or-${kind}`}><Input id={`or-${kind}`} name="outsideReason" maxLength={300} /></Field>
      {!ready && <p className="text-xs text-muted">{t('needBoth')}</p>}
    </ActionForm>
  );
}

export function DecideOutsideForm({ eventId }: { eventId: string }) {
  const t = useTranslations('hr.attendance');
  return (
    <div className="flex gap-2">
      <ActionForm action={decideOutsideAction} hidden={{ eventId, decision: 'APPROVE' }} submit={t('approve')} />
      <ActionForm action={decideOutsideAction} hidden={{ eventId, decision: 'REJECT' }} submit={t('reject')} variant="danger" />
    </div>
  );
}

export function LockMonthForm({ month }: { month: string }) {
  const t = useTranslations('hr.attendance');
  return (
    <ActionForm action={lockMonthAction} hidden={{}} submit={t('lock')}>
      <Field label={t('month')} htmlFor="lm-m"><Input id="lm-m" name="month" type="month" defaultValue={month} max={month} required /></Field>
    </ActionForm>
  );
}

export function BranchLocationForm({ branches }: { branches: { id: string; name: string; lat: number | null; lng: number | null }[] }) {
  const t = useTranslations('hr.attendance');
  return (
    <details><summary className="cursor-pointer text-sm font-medium">{t('branchLocation')}</summary>
      <ActionForm action={branchLocationAction} hidden={{}} submit={t('save')}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t('branch')} htmlFor="bl-b"><Select id="bl-b" name="branchId" required>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}{b.lat != null ? ` (${b.lat.toFixed(5)}, ${b.lng!.toFixed(5)})` : ` — ${t('notSet')}`}</option>)}</Select></Field>
          <Field label={t('lat')} htmlFor="bl-a"><Input id="bl-a" name="latitude" inputMode="decimal" required /></Field>
          <Field label={t('lng')} htmlFor="bl-o"><Input id="bl-o" name="longitude" inputMode="decimal" required /></Field>
        </div>
      </ActionForm>
    </details>
  );
}
