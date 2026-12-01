'use client';
// Owner: Stage 4 track B. The custody.audit and custody.openingLots forms (saved through the settings screen's
// updateSettingAction: a new version, with the version the form showed). Nothing is preselected while unset.
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { AuditSetting, OpeningLotsSetting } from '@mmgc/domain';
import { Alert, Button, Field, Input } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { istDay } from '../../../custody/audits/_components/dates';
import { updateSettingAction } from '../actions';

export interface SlotMeta { version: number; updatedBy: string | null; updatedAt: string | null }

const s = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();

function Shell({ settingKey, meta, build, children }: { settingKey: string; meta: SlotMeta; build: (fd: FormData) => unknown; children: ReactNode }) {
  const t = useTranslations('settings');
  const tc = useTranslations('common');
  const tb = useTranslations('audits.settings');
  const { state, pending, clientError, onSubmit } = useFormAction(updateSettingAction, IDLE as ActionState, {
    prepare: (fd) => {
      fd.set('value', JSON.stringify(build(fd)));
      fd.set('key', settingKey);
    },
  });
  const serverError = state.status === 'error'
    ? [state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => a.indexOf(m) === i).join(' ')
    : null;
  return (
    <form key={meta.version} method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="expectedVersion" value={meta.version} />
      {children}
      <Field label={t('reason')} htmlFor={`${settingKey}-reason`}>
        <Input id={`${settingKey}-reason`} name="reason" placeholder={t('reasonHint')} />
      </Field>
      {(clientError || serverError) && <Alert tone="danger">{clientError ?? serverError}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted">{meta.version ? t('lastChanged', { version: meta.version, name: meta.updatedBy ?? '—', date: meta.updatedAt ? istDay(new Date(meta.updatedAt)) : '' }) : tb('notSetYet')}</p>
        <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? tc('saving') : tc('save')}</Button>
      </div>
    </form>
  );
}

function Radios<V extends string>({ name, legend, options, value }: { name: string; legend: string; options: { value: V; label: string }[]; value: V | null }) {
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm font-medium text-ink">{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className="flex min-h-11 items-start gap-2 text-sm sm:min-h-9">
          <input type="radio" name={name} value={o.value} defaultChecked={value === o.value} className="mt-1 size-4 accent-[var(--color-navy)]" />
          <span>{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function AuditSettingForm({ value, meta }: { value: AuditSetting | null; meta: SlotMeta }) {
  const t = useTranslations('audits.settings');
  const whole = (fd: FormData, k: string, field: string) => {
    const v = s(fd, k);
    if (!/^\d+$/.test(v)) throw new Error(t('wholeNumber', { field }));
    return Number(v);
  };
  const pick = (fd: FormData, k: string, field: string) => {
    const v = s(fd, k);
    if (!v) throw new Error(t('choose', { field }));
    return v;
  };
  return (
    <Shell settingKey="custody.audit" meta={meta} build={(fd) => ({
      frequency: pick(fd, 'frequency', t('frequency')),
      sample: { kind: pick(fd, 'sampleKind', t('sampleKind')), value: whole(fd, 'sampleValue', t('sampleValue')), minimumLots: whole(fd, 'minimumLots', t('minimumLots')) },
      startWindow: { from: pick(fd, 'windowFrom', t('windowFrom')), to: pick(fd, 'windowTo', t('windowTo')) },
      completeWithinHours: whole(fd, 'completeWithinHours', t('completeWithinHours')),
      secondPersonRoles: fd.getAll('secondPersonRoles').map(String),
    })}>
      {!value && <Alert tone="warn">{t('unsetWarning')}</Alert>}
      <Radios name="frequency" legend={t('frequency')} value={value?.frequency ?? null}
        options={[{ value: 'WEEKLY', label: t('frequencies.WEEKLY') }, { value: 'DAILY', label: t('frequencies.DAILY') }, { value: 'MONTHLY', label: t('frequencies.MONTHLY') }]} />
      <Radios name="sampleKind" legend={t('sampleKind')} value={value?.sample.kind ?? null}
        options={[{ value: 'PERCENT_OF_LOTS', label: t('sampleKinds.PERCENT_OF_LOTS') }, { value: 'LOTS_PER_LOCKER', label: t('sampleKinds.LOTS_PER_LOCKER') }]} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('sampleValue')} htmlFor="aud-value" hint={t('sampleValueHint')}>
          <Input id="aud-value" name="sampleValue" inputMode="numeric" defaultValue={value?.sample.value ?? ''} />
        </Field>
        <Field label={t('minimumLots')} htmlFor="aud-min" hint={t('minimumLotsHint')}>
          <Input id="aud-min" name="minimumLots" inputMode="numeric" defaultValue={value?.sample.minimumLots ?? ''} />
        </Field>
        <Field label={t('windowFrom')} htmlFor="aud-from">
          <Input id="aud-from" name="windowFrom" type="time" defaultValue={value?.startWindow.from ?? ''} />
        </Field>
        <Field label={t('windowTo')} htmlFor="aud-to">
          <Input id="aud-to" name="windowTo" type="time" defaultValue={value?.startWindow.to ?? ''} />
        </Field>
        <Field label={t('completeWithinHours')} htmlFor="aud-hours">
          <Input id="aud-hours" name="completeWithinHours" inputMode="numeric" defaultValue={value?.completeWithinHours ?? ''} />
        </Field>
      </div>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium text-ink">{t('secondPerson')}</legend>
        {(['OH', 'COMPLIANCE'] as const).map((r) => (
          <label key={r} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
            <input type="checkbox" name="secondPersonRoles" value={r} defaultChecked={value?.secondPersonRoles.includes(r) ?? false} className="size-4" />
            {t(`roles.${r}`)}
          </label>
        ))}
      </fieldset>
    </Shell>
  );
}

export function OpeningLotsSettingForm({ value, meta }: { value: OpeningLotsSetting | null; meta: SlotMeta }) {
  const t = useTranslations('lockers.settings');
  return (
    <Shell settingKey="custody.openingLots" meta={meta} build={(fd) => {
      const v = s(fd, 'sheetWeightDifference');
      if (!v) throw new Error(t('choose'));
      return { sheetWeightDifference: v };
    }}>
      {!value && <Alert tone="warn">{t('unsetWarning')}</Alert>}
      <Radios name="sheetWeightDifference" legend={t('legend')} value={value?.sheetWeightDifference ?? null}
        options={[{ value: 'FLAG_TO_OH', label: t('rules.FLAG_TO_OH') }, { value: 'FREEZE', label: t('rules.FREEZE') }, { value: 'IGNORE', label: t('rules.IGNORE') }]} />
    </Shell>
  );
}
