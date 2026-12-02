'use client';
// Owner: 3b track B. The top-up / renewal settings forms (nothing preselected for a money rule that is not set), saved
// through the settings screen's own action (versioned, audited, expectedVersion).
import { useId, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { formatINR, parseRupees } from '@mmgc/domain';
import { Alert, Button, Field, Input } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { updateSettingAction } from '../actions';

export interface SettingMeta { version: number; updatedBy: string | null; updatedAt: string | null }

function Shell({ settingKey, meta, build, children }: { settingKey: string; meta: SettingMeta; build: (fd: FormData) => unknown; children: ReactNode }) {
  const t = useTranslations('settings');
  const tc = useTranslations('common');
  const id = useId();
  const { state, pending, clientError, onSubmit } = useFormAction(updateSettingAction, IDLE as ActionState, {
    prepare: (fd) => {
      fd.set('value', JSON.stringify(build(fd)));
      fd.set('key', settingKey);
    },
  });
  const serverError = state.status === 'error' ? [state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => a.indexOf(m) === i).join(' ') : null;
  return (
    <form key={meta.version} method="post" onSubmit={onSubmit} className="space-y-3 rounded-lg border border-line p-3">
      <input type="hidden" name="expectedVersion" value={meta.version} />
      {children}
      <Field label={t('reason')} htmlFor={`${id}-reason`}>
        <Input id={`${id}-reason`} name="reason" placeholder={t('reasonHint')} />
      </Field>
      {(clientError || serverError) && <Alert tone="danger">{clientError ?? serverError}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? tc('saving') : tc('save')}</Button>
    </form>
  );
}

function Radios({ name, legend, options, value, notChosen }: { name: string; legend: string; options: { value: string; label: string }[]; value: string | null; notChosen: string }) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-ink">{legend}</legend>
      {value === null && <Alert tone="warn">{notChosen}</Alert>}
      {options.map((o) => (
        <label key={o.value} className="flex min-h-11 items-start gap-2 text-sm sm:min-h-9">
          <input type="radio" name={name} value={o.value} defaultChecked={value === o.value} className="mt-1 size-4 accent-[var(--color-navy)]" />
          <span>{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

const pick = (fd: FormData, k: string, allowed: string[], message: string) => {
  const v = String(fd.get(k) ?? '');
  if (!allowed.includes(v)) throw new Error(message);
  return v;
};

export function TopUpRulesForm({ value, meta }: { value: { tenure: string; minimumDaysOnTopUp: string } | null; meta: SettingMeta }) {
  const t = useTranslations('topUp.settings');
  return (
    <Shell settingKey="servicing.topUp" meta={meta} build={(fd) => ({
      tenure: pick(fd, 'tenure', ['KEEP_MATURITY', 'RESTART_FROM_TOPUP'], t('choose')),
      minimumDaysOnTopUp: pick(fd, 'minimumDaysOnTopUp', ['APPLY', 'NOT_APPLY'], t('choose')),
    })}>
      <Radios name="tenure" legend={t('topUpTenure')} value={value?.tenure ?? null} notChosen={t('notChosen')}
        options={[{ value: 'KEEP_MATURITY', label: t('options.KEEP_MATURITY') }, { value: 'RESTART_FROM_TOPUP', label: t('options.RESTART_FROM_TOPUP') }]} />
      <Radios name="minimumDaysOnTopUp" legend={t('topUpMinimumDays')} value={value?.minimumDaysOnTopUp ?? null} notChosen={t('notChosen')}
        options={[{ value: 'APPLY', label: t('options.APPLY_TOPUP') }, { value: 'NOT_APPLY', label: t('options.NOT_APPLY_TOPUP') }]} />
    </Shell>
  );
}

export function ChoiceSettingForm({ settingKey, legend, value, meta, options }: { settingKey: string; legend: string; value: string | null; meta: SettingMeta; options: string[] }) {
  const t = useTranslations('topUp.settings');
  return (
    <Shell settingKey={settingKey} meta={meta} build={(fd) => pick(fd, 'choice', options, t('choose'))}>
      <Radios name="choice" legend={legend} value={value} notChosen={t('notChosen')}
        options={options.map((o) => ({ value: o, label: t(`options.${o}` as 'options.APPLY') }))} />
    </Shell>
  );
}

export function NumberSettingForm({ settingKey, label, hint, kind, value, meta }: {
  settingKey: string; label: string; hint: string; kind: 'days' | 'rupees'; value: string; meta: SettingMeta;
}) {
  const ts = useTranslations('settings');
  const id = useId();
  const shown = kind === 'rupees' && /^\d+$/.test(value) ? formatINR(BigInt(value), { symbol: false }) : value;
  return (
    <Shell settingKey={settingKey} meta={meta} build={(fd) => {
      const raw = String(fd.get('n') ?? '').trim();
      if (kind === 'days') {
        if (!/^\d+$/.test(raw)) throw new Error(ts('wholeNumber', { field: label }));
        return Number(raw);
      }
      try { return parseRupees(raw).toString(); } catch { throw new Error(ts('wholeNumber', { field: label })); }
    }}>
      <Field label={label} htmlFor={`${id}-n`} hint={hint}>
        <Input id={`${id}-n`} name="n" inputMode="decimal" defaultValue={shown} className="max-w-xs tabular-nums" />
      </Field>
    </Shell>
  );
}
