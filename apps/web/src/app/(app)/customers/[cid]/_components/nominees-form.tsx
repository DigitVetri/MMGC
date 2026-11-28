'use client';
// Owner: T4. Nominees: view, edit the whole list (share % adds up to at most 100%).
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { saveNomineesAction } from '../actions';
import { formatShareBps, parseSharePercent } from './share';

export interface NomineeView { id: string; name: string; relation: string; phone: string | null; dob: string | null; address: string; shareBps: number }
interface Draft { key: number; name: string; relation: string; phone: string; dob: string; address: string; share: string }

let nextKey = 1;
const toDraft = (n: NomineeView): Draft => ({
  key: nextKey++, name: n.name, relation: n.relation, phone: n.phone ?? '', dob: n.dob ?? '', address: n.address, share: formatShareBps(n.shareBps),
});

export function NomineesSection({ customerId, nominees, canEdit }: { customerId: string; nominees: NomineeView[]; canEdit: boolean }) {
  const t = useTranslations('customer360.nominees');
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<Draft[]>(() => nominees.map(toDraft));
  const { state, pending, onSubmit } = useFormAction(saveNomineesAction, IDLE as ActionState, {
    prepare: (fd) => { fd.set('nominees', JSON.stringify(drafts.map(({ key: _k, ...d }) => d))); },
  });
  const [prevState, setPrevState] = useState(state);
  if (prevState !== state) {
    setPrevState(state);
    if (state.status === 'ok') setEditing(false);
  }
  const total = drafts.reduce((s, d) => s + (parseSharePercent(d.share) ?? 0), 0);
  const set = (key: number, patch: Partial<Draft>) => setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  if (!editing) {
    return (
      <div className="space-y-3">
        {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
        {nominees.length === 0 ? <p className="text-sm text-muted">{t('empty')}</p> : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {nominees.map((n) => (
              <li key={n.id} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2 text-sm">
                <span><span className="font-medium text-ink">{n.name}</span> <span className="text-muted">· {n.relation}</span></span>
                <span className="tabular-nums">{t('shareValue', { share: formatShareBps(n.shareBps) })}</span>
              </li>
            ))}
          </ul>
        )}
        {canEdit && (
          <Button variant="secondary" onClick={() => { setDrafts(nominees.map(toDraft)); setEditing(true); }}>{t('edit')}</Button>
        )}
      </div>
    );
  }

  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="customerId" value={customerId} />
      {drafts.map((d, i) => {
        const id = (k: string) => `nominee-${d.key}-${k}`;
        return (
          <fieldset key={d.key} className="space-y-3 rounded-xl border border-line p-3">
            <legend className="px-1 text-sm font-medium">{t('nomineeN', { n: i + 1 })}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('name')} htmlFor={id('name')} error={fe[`${i}.name`]}>
                <Input id={id('name')} value={d.name} onChange={(e) => set(d.key, { name: e.target.value })} required maxLength={120} />
              </Field>
              <Field label={t('relation')} htmlFor={id('relation')} error={fe[`${i}.relation`]}>
                <Input id={id('relation')} value={d.relation} onChange={(e) => set(d.key, { relation: e.target.value })} required maxLength={60} />
              </Field>
              <Field label={t('phone')} htmlFor={id('phone')} error={fe[`${i}.phone`]}>
                <Input id={id('phone')} inputMode="tel" autoComplete="off" value={d.phone} onChange={(e) => set(d.key, { phone: e.target.value })} />
              </Field>
              <Field label={t('dob')} htmlFor={id('dob')} error={fe[`${i}.dob`]}>
                <Input id={id('dob')} type="date" value={d.dob} onChange={(e) => set(d.key, { dob: e.target.value })} />
              </Field>
              <Field label={t('address')} htmlFor={id('address')} className="sm:col-span-2">
                <Input id={id('address')} value={d.address} onChange={(e) => set(d.key, { address: e.target.value })} maxLength={500} />
              </Field>
              <Field label={t('share')} htmlFor={id('share')} hint={t('shareHint')} error={fe[`${i}.shareBps`]}>
                <Input id={id('share')} inputMode="decimal" value={d.share} onChange={(e) => set(d.key, { share: e.target.value })} required />
              </Field>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setDrafts((ds) => ds.filter((x) => x.key !== d.key))}>
              {t('remove', { n: i + 1 })}
            </Button>
          </fieldset>
        );
      })}
      <p className="text-sm tabular-nums text-muted" aria-live="polite">{t('totalShare', { total: formatShareBps(total) })}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={drafts.length >= 10}
          onClick={() => setDrafts((ds) => [...ds, { key: nextKey++, name: '', relation: '', phone: '', dob: '', address: '', share: ds.length ? '' : '100' }])}
        >
          {t('add')}
        </Button>
      </div>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <SubmitButton pending={pending}>{t('save')}</SubmitButton>
        <Button variant="ghost" onClick={() => setEditing(false)}>{t('cancel')}</Button>
      </div>
    </form>
  );
}
