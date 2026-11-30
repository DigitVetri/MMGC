'use client';
// Owner: 3a track B. Required settings: nothing is preselected while no MD has chosen.
import type { ReactNode } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { BEST_FIT_RULES, type BestFitRule } from '@mmgc/domain';
import { Alert, Button, Field, Input } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { saveAppraisalSettingAction } from './actions';

export interface SettingMeta { version: number; updatedBy: string | null; updatedAt: string | null }

function Shell({ settingKey, meta, build, children }: { settingKey: string; meta: SettingMeta; build: (fd: FormData) => unknown; children: ReactNode }) {
  const ts = useTranslations('settings');
  const tc = useTranslations('common');
  const format = useFormatter();
  const { state, pending, clientError, onSubmit } = useFormAction(saveAppraisalSettingAction, IDLE as ActionState, {
    prepare: (fd) => {
      fd.set('value', JSON.stringify(build(fd)));
      fd.set('key', settingKey);
    },
  });
  const serverError = state.status === 'error'
    ? [state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => a.indexOf(m) === i).join(' ')
    : null;
  const id = settingKey.replace('.', '-');
  return (
    <form key={meta.version} method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="expectedVersion" value={meta.version} />
      {children}
      <Field label={ts('reason')} htmlFor={`${id}-reason`}>
        <Input id={`${id}-reason`} name="reason" placeholder={ts('reasonHint')} />
      </Field>
      {(clientError || serverError) && <Alert tone="danger">{clientError ?? serverError}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted">
          {meta.version && meta.updatedAt
            ? ts('lastChanged', { version: meta.version, name: meta.updatedBy ?? '—', date: format.dateTime(new Date(meta.updatedAt), { dateStyle: 'medium', timeStyle: 'short' }) })
            : null}
        </p>
        <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? tc('saving') : tc('save')}</Button>
      </div>
    </form>
  );
}

export function BestFitRuleForm({ value, meta, safe }: { value: BestFitRule | null; meta: SettingMeta; safe: string }) {
  const t = useTranslations('appraisal.settings');
  return (
    <Shell
      settingKey="appraisal.bestFitRule"
      meta={meta}
      build={(fd) => {
        const v = fd.get('rule');
        if (typeof v !== 'string' || !(BEST_FIT_RULES as readonly string[]).includes(v)) throw new Error(t('chooseRule'));
        return v;
      }}
    >
      <p className="text-sm font-medium">{value ? t('bestFitCurrent', { rule: t(`rules.${value}`, { safe }) }) : t('bestFitNotSet')}</p>
      <fieldset className="space-y-1">
        <legend className="mb-2 text-sm font-medium text-ink">{t('bestFitLegend')}</legend>
        {BEST_FIT_RULES.map((r) => (
          <label key={r} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 hover:bg-sunken">
            <input type="radio" name="rule" value={r} defaultChecked={value === r} className="h-5 w-5 accent-navy" />
            <span className="text-sm">{t(`rules.${r}`, { safe })}</span>
          </label>
        ))}
      </fieldset>
    </Shell>
  );
}

export function MaxRateAgeForm({ value, meta }: { value: number | null; meta: SettingMeta }) {
  const t = useTranslations('appraisal.settings');
  return (
    <Shell
      settingKey="appraisal.maxRateAgeDays"
      meta={meta}
      build={(fd) => {
        const v = String(fd.get('days') ?? '').trim();
        if (!/^\d{1,3}$/.test(v) || Number(v) > 365) throw new Error(t('enterDays'));
        return Number(v);
      }}
    >
      <p className="text-sm font-medium">{value === null ? t('maxAgeNotSet') : t('maxAgeCurrent', { days: value })}</p>
      <Field label={t('maxAgeLabel')} htmlFor="ap-max-age" hint={t('maxAgeHint')}>
        <Input id="ap-max-age" name="days" inputMode="numeric" autoComplete="off" maxLength={2} defaultValue={value ?? ''} className="max-w-32 tabular-nums" />
      </Field>
    </Shell>
  );
}
