'use client';
// Owner: Stage 4 track D. The insurance.check form: every choice required, nothing preselected (Q13 recommends the
// latest approved rate, 30 days and 90 % — shown as options, never chosen for the MD).
import { useId, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { Alert, Button, Field, Input } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { updateSettingAction } from '../actions';

const BASES = ['METAL_VALUE_LATEST_APPROVED_RATE', 'METAL_VALUE_BOOKING_RATE', 'LOAN_PRINCIPAL_OUTSTANDING'] as const;
export interface InsuranceCheckValue {
  valuationBasis: (typeof BASES)[number];
  expiryWarningDays: number;
  earlyWarningPercentOfCover: number | null;
}

const s = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();

export function InsuranceCheckSettingForm({ value, meta }: {
  value: InsuranceCheckValue | null;
  meta: { version: number; updatedBy: string | null; updatedAt: string | null };
}) {
  const t = useTranslations('insurance.settings');
  const ts = useTranslations('settings');
  const tc = useTranslations('common');
  const format = useFormatter();
  const id = useId();
  const [early, setEarly] = useState<'' | 'no' | 'yes'>(value === null ? '' : value.earlyWarningPercentOfCover === null ? 'no' : 'yes');
  const { state, pending, clientError, onSubmit } = useFormAction(updateSettingAction, IDLE as ActionState, {
    prepare: (fd) => {
      const basis = s(fd, 'basis');
      if (!(BASES as readonly string[]).includes(basis)) throw new Error(t('chooseBasis'));
      const days = s(fd, 'days');
      if (!/^\d{1,3}$/.test(days) || Number(days) > 365) throw new Error(t('wholeDays'));
      const e = s(fd, 'early');
      if (e !== 'yes' && e !== 'no') throw new Error(t('chooseEarly'));
      let pct: number | null = null;
      if (e === 'yes') {
        const p = s(fd, 'percent');
        if (!/^\d{1,3}$/.test(p) || Number(p) < 1 || Number(p) > 100) throw new Error(t('wholePercent'));
        pct = Number(p);
      }
      fd.set('key', 'insurance.check');
      fd.set('value', JSON.stringify({ valuationBasis: basis, expiryWarningDays: Number(days), earlyWarningPercentOfCover: pct }));
    },
  });
  const serverError = state.status === 'error'
    ? [state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => a.indexOf(m) === i).join(' ')
    : null;
  return (
    <form key={meta.version} method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="expectedVersion" value={meta.version} />
      {value === null && <Alert tone="warn">{t('notSet')}</Alert>}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">{t('basisLegend')}</legend>
        {BASES.map((b) => (
          <label key={b} className="flex min-h-11 items-start gap-2 text-sm sm:min-h-9">
            <input type="radio" name="basis" value={b} defaultChecked={value?.valuationBasis === b} className="mt-1 size-4 accent-[var(--color-navy)]" />
            <span>{t(`basis.${b}`)}</span>
          </label>
        ))}
      </fieldset>
      <Field label={t('expiryDays')} htmlFor={`${id}-days`} hint={t('expiryDaysHint')}>
        <Input id={`${id}-days`} name="days" inputMode="numeric" defaultValue={value?.expiryWarningDays ?? ''} className="max-w-xs tabular-nums" />
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">{t('earlyLegend')}</legend>
        <label className="flex min-h-11 items-start gap-2 text-sm sm:min-h-9">
          <input type="radio" name="early" value="no" checked={early === 'no'} onChange={() => setEarly('no')} className="mt-1 size-4 accent-[var(--color-navy)]" />
          <span>{t('earlyNo')}</span>
        </label>
        <label className="flex min-h-11 items-start gap-2 text-sm sm:min-h-9">
          <input type="radio" name="early" value="yes" checked={early === 'yes'} onChange={() => setEarly('yes')} className="mt-1 size-4 accent-[var(--color-navy)]" />
          <span>{t('earlyYes')}</span>
        </label>
        {early === 'yes' && (
          <Field label={t('earlyPercent')} htmlFor={`${id}-pct`}>
            <Input id={`${id}-pct`} name="percent" inputMode="numeric" defaultValue={value?.earlyWarningPercentOfCover ?? ''} className="max-w-xs tabular-nums" />
          </Field>
        )}
      </fieldset>
      <Field label={ts('reason')} htmlFor={`${id}-reason`}>
        <Input id={`${id}-reason`} name="reason" placeholder={ts('reasonHint')} />
      </Field>
      {(clientError || serverError) && <Alert tone="danger">{clientError ?? serverError}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted">
          {meta.version && meta.updatedAt
            ? ts('lastChanged', { version: meta.version, name: meta.updatedBy ?? '—', date: format.dateTime(new Date(meta.updatedAt), { dateStyle: 'medium', timeStyle: 'short' }) })
            : t('notSet')}
        </p>
        <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? tc('saving') : tc('save')}</Button>
      </div>
    </form>
  );
}
