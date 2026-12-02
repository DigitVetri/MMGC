'use client';
// Owner: Stage 4 track C. The three track C setting forms (custody.transitAlert, custody.runnerLocation,
// custody.syncConflict). Every choice is required and nothing is preselected (no MMGC rule is assumed); the server
// validates again with the registry's schema (updateSettingAction → updateSetting).
import { useId, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Badge, Button, Field, Input } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { updateSettingAction } from '../actions';
import { istTime } from '../../../field/_lib/snapshot';

export interface SettingMeta {
  version: number;
  updatedBy: string | null;
  updatedAt: string | null;
  isSet: boolean;
}

const s = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();

function SettingForm({ settingKey, meta, title, notSet, prepare, children }: {
  settingKey: string;
  meta: SettingMeta;
  title: string;
  notSet: string;
  prepare: (fd: FormData) => unknown;
  children: ReactNode;
}) {
  const t = useTranslations('transit.settings');
  const ts = useTranslations('settings');
  const tc = useTranslations('common');
  const id = useId();
  const { state, pending, clientError, onSubmit } = useFormAction(updateSettingAction, IDLE as ActionState, {
    prepare: (fd) => {
      const value = prepare(fd);
      fd.set('key', settingKey);
      fd.set('value', JSON.stringify(value));
    },
  });
  const serverError = state.status === 'error'
    ? [state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => a.indexOf(m) === i).join(' ')
    : null;
  return (
    <form key={meta.version} method="post" onSubmit={onSubmit} className="space-y-3 rounded-lg border border-line p-4" aria-label={title}>
      <input type="hidden" name="expectedVersion" value={meta.version} />
      <h4 className="flex flex-wrap items-center gap-2 font-medium text-ink">
        {title}
        {meta.isSet ? <Badge tone="ok">{ts('custody.set')}</Badge> : <Badge tone="warn">{ts('custody.notSet')}</Badge>}
      </h4>
      {!meta.isSet && <Alert tone="warn">{notSet}</Alert>}
      {children}
      <Field label={ts('reason')} htmlFor={`${id}-reason`}>
        <Input id={`${id}-reason`} name="reason" placeholder={ts('reasonHint')} />
      </Field>
      {(clientError || serverError) && <Alert tone="danger">{clientError ?? serverError}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted">
          {meta.isSet && meta.updatedAt ? t('lastChanged', { version: meta.version, name: meta.updatedBy ?? '—', date: istTime(meta.updatedAt) }) : notSet}
        </p>
        <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? tc('saving') : tc('save')}</Button>
      </div>
    </form>
  );
}

function Choice({ name, value, label, defaultChecked }: { name: string; value: string; label: string; defaultChecked: boolean }) {
  return (
    <label className="flex min-h-11 items-start gap-2 text-sm sm:min-h-9">
      <input type="radio" name={name} value={value} defaultChecked={defaultChecked} className="mt-1 size-4 accent-[var(--color-navy)]" />
      <span>{label}</span>
    </label>
  );
}

const WHOLE_MINUTES = /^\d{1,5}$/;

export function TransitAlertForm({ value, meta }: { value: { ohAfterMinutes: number; mdAfterMinutes: number } | null; meta: SettingMeta }) {
  const t = useTranslations('transit.settings.transitAlert');
  const id = useId();
  return (
    <SettingForm
      settingKey="custody.transitAlert" meta={meta} title={t('title')} notSet={t('notSet')}
      prepare={(fd) => {
        const oh = s(fd, 'oh');
        const md = s(fd, 'md');
        if (!WHOLE_MINUTES.test(oh) || !WHOLE_MINUTES.test(md) || Number(oh) < 1 || Number(md) < Number(oh)) throw new Error(t('errors'));
        return { ohAfterMinutes: Number(oh), mdAfterMinutes: Number(md) };
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('oh')} htmlFor={`${id}-oh`} hint={t('hint')}>
          <Input id={`${id}-oh`} name="oh" inputMode="numeric" defaultValue={value?.ohAfterMinutes ?? ''} className="tabular-nums" />
        </Field>
        <Field label={t('md')} htmlFor={`${id}-md`}>
          <Input id={`${id}-md`} name="md" inputMode="numeric" defaultValue={value?.mdAfterMinutes ?? ''} className="tabular-nums" />
        </Field>
      </div>
    </SettingForm>
  );
}

export function RunnerLocationForm({ value, meta }: { value: { whenUnavailable: 'REFUSE' | 'ALLOW_WITH_REASON_AND_ALERT' } | null; meta: SettingMeta }) {
  const t = useTranslations('transit.settings.runnerLocation');
  return (
    <SettingForm
      settingKey="custody.runnerLocation" meta={meta} title={t('title')} notSet={t('notSet')}
      prepare={(fd) => {
        const v = s(fd, 'whenUnavailable');
        if (v !== 'REFUSE' && v !== 'ALLOW_WITH_REASON_AND_ALERT') throw new Error(t('choose'));
        return { whenUnavailable: v };
      }}
    >
      <fieldset className="space-y-1">
        <legend className="sr-only">{t('title')}</legend>
        {(['REFUSE', 'ALLOW_WITH_REASON_AND_ALERT'] as const).map((o) => (
          <Choice key={o} name="whenUnavailable" value={o} label={t(o)} defaultChecked={value?.whenUnavailable === o} />
        ))}
      </fieldset>
    </SettingForm>
  );
}

export function SyncConflictForm({ value, meta }: { value: { freezeLot: boolean } | null; meta: SettingMeta }) {
  const t = useTranslations('transit.settings.syncConflict');
  return (
    <SettingForm
      settingKey="custody.syncConflict" meta={meta} title={t('title')} notSet={t('notSet')}
      prepare={(fd) => {
        const v = s(fd, 'freezeLot');
        if (v !== 'yes' && v !== 'no') throw new Error(t('choose'));
        return { freezeLot: v === 'yes' };
      }}
    >
      <fieldset className="space-y-1">
        <legend className="sr-only">{t('title')}</legend>
        <Choice name="freezeLot" value="yes" label={t('yes')} defaultChecked={value?.freezeLot === true} />
        <Choice name="freezeLot" value="no" label={t('no')} defaultChecked={value?.freezeLot === false} />
      </fieldset>
    </SettingForm>
  );
}
