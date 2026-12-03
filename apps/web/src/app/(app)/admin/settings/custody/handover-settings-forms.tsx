'use client';
// Owner: Stage 4 track A. The forms for custody.weightToleranceMg, custody.handoverAlert, custody.counterToLocker and
// custody.unfreeze — saved through the settings screen's updateSettingAction (a new version, with the version the form
// showed). Every choice is required with no preselection while unset (nothing is assumed for MMGC); the domain schema
// checks the values on save.
import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { CounterToLockerSetting, HandoverAlertSetting, UnfreezeSetting } from '@mmgc/domain';
import { Alert, Button, Field, Input } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { istDay } from '../../../custody/_components/format';
import { updateSettingAction } from '../actions';

export interface SlotMeta { version: number; updatedBy: string | null; updatedAt: string | null }

const s = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();

function Shell({ settingKey, meta, build, children }: { settingKey: string; meta: SlotMeta; build: (fd: FormData) => unknown; children: ReactNode }) {
  const t = useTranslations('settings');
  const tc = useTranslations('common');
  const ta = useTranslations('custody.settings');
  const { state, pending, clientError, onSubmit } = useFormAction(updateSettingAction, IDLE as ActionState, {
    prepare: (fd) => {
      fd.set('value', JSON.stringify(build(fd)));
      fd.set('key', settingKey);
    },
  });
  const serverError = state.status === 'error'
    ? [state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => a.indexOf(m) === i).join(' ')
    : null;
  const id = settingKey.replace(/\W/g, '-');
  return (
    <form key={meta.version} method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="expectedVersion" value={meta.version} />
      {children}
      <Field label={t('reason')} htmlFor={`${id}-reason`}>
        <Input id={`${id}-reason`} name="reason" placeholder={t('reasonHint')} />
      </Field>
      {(clientError || serverError) && <Alert tone="danger">{clientError ?? serverError}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted">
          {meta.version ? t('lastChanged', { version: meta.version, name: meta.updatedBy ?? '—', date: meta.updatedAt ? istDay(new Date(meta.updatedAt)) : '' }) : ta('notSetYet')}
        </p>
        <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? tc('saving') : tc('save')}</Button>
      </div>
    </form>
  );
}

function Radios<V extends string>({ name, legend, options, value, onChange }: {
  name: string; legend: string; options: { value: V; label: string }[]; value: V | null; onChange?: (v: V) => void;
}) {
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm font-medium text-ink">{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className="flex min-h-11 items-start gap-2 text-sm">
          <input type="radio" name={name} value={o.value} defaultChecked={value === o.value} onChange={() => onChange?.(o.value)} className="mt-1 size-4" />
          <span>{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** A whole number from a field, or a plain error naming the field. */
function useWhole() {
  const t = useTranslations('custody.settings');
  return (fd: FormData, k: string, field: string) => {
    const v = s(fd, k);
    if (!/^\d{1,9}$/.test(v)) throw new Error(t('wholeNumber', { field }));
    return Number(v);
  };
}

export function ToleranceForm({ value, meta }: { value: number | null; meta: SlotMeta }) {
  const t = useTranslations('custody.settings.tolerance');
  const whole = useWhole();
  return (
    <Shell settingKey="custody.weightToleranceMg" meta={meta} build={(fd) => whole(fd, 'toleranceMg', t('label'))}>
      {value === null && <Alert tone="warn">{t('unset')}</Alert>}
      <Field label={t('label')} htmlFor="set-tolerance" hint={t('hint')}>
        <Input id="set-tolerance" name="toleranceMg" inputMode="numeric" defaultValue={value ?? ''} className="tabular-nums" />
      </Field>
    </Shell>
  );
}

export function HandoverAlertForm({ value, meta }: { value: HandoverAlertSetting | null; meta: SlotMeta }) {
  const t = useTranslations('custody.settings.alert');
  const whole = useWhole();
  return (
    <Shell settingKey="custody.handoverAlert" meta={meta} build={(fd) => ({
      receiverAfterMinutes: whole(fd, 'receiverAfterMinutes', t('receiver')), ohAfterMinutes: whole(fd, 'ohAfterMinutes', t('oh')),
    })}>
      {value === null && <Alert tone="warn">{t('unset')}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('receiver')} htmlFor="set-alert-receiver">
          <Input id="set-alert-receiver" name="receiverAfterMinutes" inputMode="numeric" defaultValue={value?.receiverAfterMinutes ?? ''} className="tabular-nums" />
        </Field>
        <Field label={t('oh')} htmlFor="set-alert-oh">
          <Input id="set-alert-oh" name="ohAfterMinutes" inputMode="numeric" defaultValue={value?.ohAfterMinutes ?? ''} className="tabular-nums" />
        </Field>
      </div>
    </Shell>
  );
}

export function CounterToLockerForm({ value, meta }: { value: CounterToLockerSetting | null; meta: SlotMeta }) {
  const t = useTranslations('custody.settings.counter');
  const ts = useTranslations('custody.settings');
  const whole = useWhole();
  const [mode, setMode] = useState<CounterToLockerSetting['mode'] | null>(value?.mode ?? null);
  return (
    <Shell settingKey="custody.counterToLocker" meta={meta} build={(fd) => {
      const m = s(fd, 'mode');
      if (m === 'WITHIN_MINUTES') return { mode: m, minutes: whole(fd, 'minutes', t('minutes')) };
      if (m === 'BY_TIME_OF_DAY') {
        const time = s(fd, 'time');
        if (!time) throw new Error(ts('choose', { field: t('time') }));
        return { mode: m, time };
      }
      throw new Error(ts('choose', { field: t('mode') }));
    }}>
      {value === null && <Alert tone="warn">{t('unset')}</Alert>}
      <Radios name="mode" legend={t('mode')} value={value?.mode ?? null} onChange={setMode}
        options={[{ value: 'WITHIN_MINUTES', label: t('WITHIN_MINUTES') }, { value: 'BY_TIME_OF_DAY', label: t('BY_TIME_OF_DAY') }]} />
      {mode === 'WITHIN_MINUTES' && (
        <Field label={t('minutes')} htmlFor="set-counter-minutes">
          <Input id="set-counter-minutes" name="minutes" inputMode="numeric" defaultValue={value?.mode === 'WITHIN_MINUTES' ? value.minutes : ''} className="tabular-nums" />
        </Field>
      )}
      {mode === 'BY_TIME_OF_DAY' && (
        <Field label={t('time')} htmlFor="set-counter-time">
          <Input id="set-counter-time" name="time" type="time" defaultValue={value?.mode === 'BY_TIME_OF_DAY' ? value.time : ''} />
        </Field>
      )}
    </Shell>
  );
}

export function UnfreezeForm({ value, meta }: { value: UnfreezeSetting | null; meta: SlotMeta }) {
  const t = useTranslations('custody.settings.unfreeze');
  const ts = useTranslations('custody.settings');
  const yesNo = (fd: FormData, k: string, field: string) => {
    const v = s(fd, k);
    if (v !== 'yes' && v !== 'no') throw new Error(ts('choose', { field }));
    return v === 'yes';
  };
  const pick = (b: boolean | undefined) => (b === undefined ? null : b ? 'yes' : 'no');
  return (
    <Shell settingKey="custody.unfreeze" meta={meta} build={(fd) => ({
      excludeInvolvedStaff: yesNo(fd, 'excludeInvolvedStaff', t('exclude')), allowReferenceCorrection: yesNo(fd, 'allowReferenceCorrection', t('correction')),
    })}>
      {value === null && <Alert tone="warn">{t('unset')}</Alert>}
      <Radios name="excludeInvolvedStaff" legend={t('exclude')} value={pick(value?.excludeInvolvedStaff)}
        options={[{ value: 'yes', label: t('excludeYes') }, { value: 'no', label: t('excludeNo') }]} />
      <Radios name="allowReferenceCorrection" legend={t('correction')} value={pick(value?.allowReferenceCorrection)}
        options={[{ value: 'yes', label: t('correctionYes') }, { value: 'no', label: t('correctionNo') }]} />
    </Shell>
  );
}
