'use client';
// Owner: Stage 6 track C. The Log dialog on a list card: how the customer was contacted, the outcome, the loans, a promise
// (date, optional time, amount), the next follow-up, a note. A visit records the phone's location (DV 6.106).
import Link from 'next/link';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Field, Input, Select } from '@mmgc/ui';
import { VoiceNote } from '@/components/voice/voice-note';
import { Result } from '@/components/takeover-forms';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { logFollowUpAction } from './actions';

export interface OutcomeChoice { code: string; label: string | null; needsNote: boolean }

export function LogForm({ customerId, loans, outcomes, today, maxDate }: {
  customerId: string; loans: { id: string; subHead: string }[]; outcomes: OutcomeChoice[]; today: string; maxDate: string;
}) {
  const t = useTranslations('collection.log');
  const { state, pending, clientError, onSubmit } = useFormAction(logFollowUpAction, IDLE as ActionState);
  const [outcome, setOutcome] = useState('');
  const [channel, setChannel] = useState('CALL');
  const [geo, setGeo] = useState<{ lat: number; lng: number; acc: number } | null>(null);
  const [geoMsg, setGeoMsg] = useState<string | null>(null);
  const choice = outcomes.find((o) => o.code === outcome);
  const pickChannel = (c: string) => {
    setChannel(c);
    if (c === 'VISIT' && !geo && typeof navigator !== 'undefined' && navigator.geolocation) {
      setGeoMsg(t('locating'));
      navigator.geolocation.getCurrentPosition(
        (p) => { setGeo({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }); setGeoMsg(t('located')); },
        () => setGeoMsg(t('noLocation')),
        { enableHighAccuracy: true, timeout: 15_000 },
      );
    }
  };
  if (state.status === 'ok') return <Result state={state} clientError={null} />;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3 border-t border-line pt-3">
      <input type="hidden" name="customerId" value={customerId} />
      {geo && <><input type="hidden" name="geoLat" value={geo.lat} /><input type="hidden" name="geoLng" value={geo.lng} /><input type="hidden" name="geoAccuracy" value={geo.acc} /></>}
      <fieldset>
        <legend className="mb-1 text-sm font-medium">{t('channel')}</legend>
        <div className="flex flex-wrap gap-2">
          {(['CALL', 'WHATSAPP', 'VISIT', 'COUNTER'] as const).map((c) => (
            <label key={c} className="flex min-h-11 items-center gap-2 rounded-lg border border-line px-3 text-sm">
              <input type="radio" name="channel" value={c} checked={channel === c} onChange={() => pickChannel(c)} /> {t(`channels.${c}`)}
            </label>
          ))}
        </div>
        {channel === 'VISIT' && geoMsg && <p className="mt-1 text-xs text-muted">{geoMsg}</p>}
      </fieldset>
      <Field label={t('outcome')} htmlFor={`o-${customerId}`}>
        <Select id={`o-${customerId}`} name="outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)} required>
          <option value="" disabled>{t('choose')}</option>
          {outcomes.map((o) => <option key={o.code} value={o.code}>{o.label ?? t(`outcomes.${o.code}`)}</option>)}
        </Select>
      </Field>
      {loans.length > 1 && (
        <fieldset>
          <legend className="mb-1 text-sm font-medium">{t('loans')}</legend>
          {loans.map((l) => <label key={l.id} className="mr-4 inline-flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="loanIds" value={l.id} defaultChecked /> {l.subHead}</label>)}
        </fieldset>
      )}
      {loans.length === 1 && <input type="hidden" name="loanIds" value={loans[0]!.id} />}
      {outcome === 'PAID' && <p className="text-sm">{t('paidHint')} {loans.map((l) => <Link key={l.id} href={`/loans/${l.id}#payment`} className="mr-2 underline">{l.subHead}</Link>)}</p>}
      {outcome === 'PROMISED' && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t('promiseDate')} htmlFor={`pd-${customerId}`}><Input id={`pd-${customerId}`} name="promiseDate" type="date" min={today} max={maxDate} required /></Field>
          <Field label={t('promiseTime')} htmlFor={`pt-${customerId}`} hint={t('promiseTimeHint')}><Input id={`pt-${customerId}`} name="promiseTime" type="time" /></Field>
          <Field label={t('promiseAmount')} htmlFor={`pa-${customerId}`}><Input id={`pa-${customerId}`} name="promiseAmount" inputMode="decimal" required /></Field>
        </div>
      )}
      <Field label={outcome === 'CALL_BACK' ? t('callBackAt') : t('nextAt')} htmlFor={`n-${customerId}`}>
        <Input id={`n-${customerId}`} name="nextFollowUpAt" type="datetime-local" required={outcome === 'CALL_BACK'} />
      </Field>
      <Field label={choice?.needsNote ? t('noteRequired') : t('note')} htmlFor={`note-${customerId}`}>
        <VoiceNote id={`note-${customerId}`} name="note" rows={2} maxLength={1000} required={choice?.needsNote ?? false} />
      </Field>
      <Result state={state} clientError={clientError} />
      <Button type="submit" disabled={pending}>{t('save')}</Button>
    </form>
  );
}
