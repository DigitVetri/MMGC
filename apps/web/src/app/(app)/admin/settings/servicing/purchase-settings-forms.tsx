'use client';
// Owner: 3b track D. The gold-purchase settings forms (MD only: settings.manage). Every rule is required with no default:
// an unset rule shows "not set" and nothing is preselected. Saved through the settings screen's own action (versioned,
// audited with the reason, expectedVersion refuses a save on top of someone else's change).
import { useId, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { PURCHASE_DEDUCTION_CODES, type PurchaseDeductionsSetting } from '@mmgc/domain';
import { Alert, Button, Field, Input } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { updateSettingAction } from '../actions';
import { deductionsFromForm, deductionsToForm } from './purchase-settings-model';

export interface PurchaseSettingMeta { version: number; updatedBy: string | null; updatedAt: string | null }

function Shell({ settingKey, label, meta, build, children }: { settingKey: string; label: string; meta: PurchaseSettingMeta; build: (fd: FormData) => unknown; children: ReactNode }) {
  const ts = useTranslations('settings');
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
    <form key={meta.version} method="post" onSubmit={onSubmit} className="space-y-3 rounded-lg border border-line p-3" aria-label={label}>
      <input type="hidden" name="expectedVersion" value={meta.version} />
      {children}
      <Field label={ts('reason')} htmlFor={`${id}-reason`}>
        <Input id={`${id}-reason`} name="reason" placeholder={ts('reasonHint')} />
      </Field>
      {(clientError || serverError) && <Alert tone="danger">{clientError ?? serverError}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? tc('saving') : tc('save')}</Button>
    </form>
  );
}

/** One of the three choice rules (shortfall, accounting, rate basis): radios, nothing preselected while unset. */
export function PurchaseChoiceForm({ settingKey, legend, hint, value, meta, options }: {
  settingKey: 'purchase.shortfall' | 'purchase.deductionAccounting' | 'purchase.rateBasis'; legend: string; hint: string; value: string | null;
  meta: PurchaseSettingMeta; options: { value: string; label: string }[];
}) {
  const t = useTranslations('purchase.settings');
  return (
    <Shell settingKey={settingKey} label={legend} meta={meta} build={(fd) => {
      const v = String(fd.get('choice') ?? '');
      if (!options.some((o) => o.value === v)) throw new Error(t('choose'));
      return v;
    }}>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">{legend}</legend>
        <p className="text-xs text-muted">{hint}</p>
        {value === null && <Alert tone="warn">{t('notSet')}</Alert>}
        {options.map((o) => (
          <label key={o.value} className="flex min-h-11 items-start gap-2 text-sm sm:min-h-9">
            <input type="radio" name="choice" value={o.value} defaultChecked={value === o.value} className="mt-1 size-4 accent-[var(--color-navy)]" />
            <span>{o.label}</span>
          </label>
        ))}
      </fieldset>
    </Shell>
  );
}

/** purchase.deductions: the four lines of answer 1.7, each a % of the value or a fixed ₹ amount; or "no deductions" on purpose. */
export function PurchaseDeductionsForm({ value, meta }: { value: PurchaseDeductionsSetting | null; meta: PurchaseSettingMeta }) {
  const t = useTranslations('purchase.settings');
  const td = useTranslations('purchase.deduction');
  const id = useId();
  const shown = deductionsToForm(value);
  const [none, setNone] = useState(false);
  return (
    <Shell settingKey="purchase.deductions" label={t('deductions')} meta={meta} build={(fd) => {
      const r = deductionsFromForm((n) => (fd.get(n) === null ? null : String(fd.get(n))));
      if (r.ok) return r.value;
      const line = td(r.error.code);
      throw new Error(r.error.problem === 'choose' ? t('chooseLine', { line }) : `${line}: ${t(r.error.problem)}`);
    }}>
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-ink">{t('deductions')}</legend>
        <p className="text-xs text-muted">{t('deductionsHint')}</p>
        {value === null && <Alert tone="warn">{t('notSet')}</Alert>}
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
          <input type="checkbox" name="noDeductions" checked={none} onChange={(e) => setNone(e.currentTarget.checked)} className="size-4 accent-[var(--color-navy)]" />
          <span>{t('noDeductions')}</span>
        </label>
        {!none && PURCHASE_DEDUCTION_CODES.map((code) => (
          <fieldset key={code} className="space-y-2 rounded-lg border border-line/70 p-3">
            <legend className="px-1 text-sm font-medium text-ink">{td(code)}</legend>
            <div className="flex flex-wrap gap-x-4">
              {(['PERCENT_OF_VALUE', 'FIXED'] as const).map((k) => (
                <label key={k} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
                  <input type="radio" name={`kind:${code}`} value={k} defaultChecked={shown[code].kind === k} className="size-4 accent-[var(--color-navy)]" />
                  <span>{k === 'FIXED' ? t('kindFixed') : t('kindPercent')}</span>
                </label>
              ))}
            </div>
            <Field label={t('lineValue', { line: td(code) })} htmlFor={`${id}-${code}`} hint={t('lineValueHint')}>
              <Input id={`${id}-${code}`} name={`value:${code}`} inputMode="decimal" defaultValue={shown[code].text} className="max-w-xs tabular-nums" />
            </Field>
          </fieldset>
        ))}
      </fieldset>
    </Shell>
  );
}
