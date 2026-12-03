'use client';
import { useState, type ReactNode } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { CUSTOMER_LANGUAGES, LOAN_TYPES, formatBps, formatINR, parsePercentToBps, parseRupees, type CustomerLanguage } from '@mmgc/domain';
import { Alert, Button, Field, Input, Select, Textarea } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { updateSettingAction } from './actions';

export interface SettingMeta { version: number; updatedBy: string | null; updatedAt: string | null }

const s = (fd: FormData, k: string) => String(fd.get(k) ?? '');
/** Whole numbers only ("12"): anything else (1.5, 12abc, -3, empty) is a plain-English error naming the field. */
function useInt() {
  const t = useTranslations('settings');
  return (fd: FormData, k: string, field: string): number => {
    const v = s(fd, k).trim();
    if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v))) throw new Error(t('wholeNumber', { field }));
    return Number(v);
  };
}

/**
 * Editable rows that start from the saved value and re-initialise whenever a new version is saved,
 * so the rows never show (or resubmit) values from before the last save.
 */
function useRows<T extends object>(value: T[], version: number) {
  const init = () => value.map((v, i) => ({ ...v, key: i }));
  const [state, setState] = useState(() => ({ version, rows: init() }));
  let current = state;
  if (state.version !== version) {
    current = { version, rows: init() };
    setState(current);
  }
  const setRows = (rows: typeof current.rows) => setState({ version: current.version, rows });
  return [current.rows, setRows] as const;
}
const paise = (fd: FormData, k: string) => parseRupees(s(fd, k)).toString();
const rupees = (p: string) => formatINR(BigInt(p), { symbol: false });

/**
 * Submits through useFormAction (onSubmit, not the form `action` prop) so React does not
 * auto-reset the fields: on an error the user's input stays. `key={meta.version}` remounts
 * the form after a successful save so it shows the newly saved values.
 */
function Shell({ settingKey, meta, build, children }: { settingKey: string; meta: SettingMeta; build: (fd: FormData) => unknown; children: ReactNode }) {
  const t = useTranslations('settings');
  const tc = useTranslations('common');
  const format = useFormatter();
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
      {/* The version shown here; the server refuses the save if someone else saved a newer one meanwhile. */}
      <input type="hidden" name="expectedVersion" value={meta.version} />
      {children}
      <Field label={t('reason')} htmlFor={`${settingKey}-reason`}>
        <Input id={`${settingKey}-reason`} name="reason" placeholder={t('reasonHint')} />
      </Field>
      {(clientError || serverError) && <Alert tone="danger">{clientError ?? serverError}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted">
          {meta.version && meta.updatedAt
            ? t('lastChanged', { version: meta.version, name: meta.updatedBy ?? '—', date: format.dateTime(new Date(meta.updatedAt), { dateStyle: 'medium', timeStyle: 'short' }) })
            : t('usingDefault')}
        </p>
        <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? tc('saving') : tc('save')}</Button>
      </div>
    </form>
  );
}

export function CompanyForm({ value, meta }: { value: { name: string; legalName: string; address: string; phone: string; gstin: string }; meta: SettingMeta }) {
  const t = useTranslations('settings.company');
  return (
    <Shell settingKey="company" meta={meta} build={(fd) => ({ name: s(fd, 'name'), legalName: s(fd, 'legalName'), address: s(fd, 'address'), phone: s(fd, 'phone'), gstin: s(fd, 'gstin') })}>
      <div className="grid gap-4 sm:grid-cols-2">
        {(['name', 'legalName', 'address', 'phone', 'gstin'] as const).map((k) => (
          <Field key={k} label={t(k)} htmlFor={`company-${k}`}><Input id={`company-${k}`} name={k} defaultValue={value[k]} /></Field>
        ))}
      </div>
    </Shell>
  );
}

export function LtvBandsForm({ value, meta }: { value: { safeBelowBps: number; watchBelowBps: number; highBelowBps: number; criticalBelowBps: number }; meta: SettingMeta }) {
  const t = useTranslations('settings.ltv');
  const pct = (b: number) => formatBps(b).replace('%', '');
  return (
    <Shell settingKey="ltv.bands" meta={meta} build={(fd) => ({ safeBelowBps: parsePercentToBps(s(fd, 'safe')), watchBelowBps: parsePercentToBps(s(fd, 'watch')), highBelowBps: parsePercentToBps(s(fd, 'high')), criticalBelowBps: parsePercentToBps(s(fd, 'critical')) })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('safeBelow')} htmlFor="ltv-safe"><Input id="ltv-safe" name="safe" inputMode="decimal" defaultValue={pct(value.safeBelowBps)} /></Field>
        <Field label={t('watchBelow')} htmlFor="ltv-watch"><Input id="ltv-watch" name="watch" inputMode="decimal" defaultValue={pct(value.watchBelowBps)} /></Field>
        <Field label={t('highBelow')} htmlFor="ltv-high"><Input id="ltv-high" name="high" inputMode="decimal" defaultValue={pct(value.highBelowBps)} /></Field>
        <Field label={t('criticalBelow')} htmlFor="ltv-critical"><Input id="ltv-critical" name="critical" inputMode="decimal" defaultValue={pct(value.criticalBelowBps)} /></Field>
      </div>
      <p className="text-xs text-muted">{t('preview', { safe: formatBps(value.safeBelowBps), watch: formatBps(value.watchBelowBps), high: formatBps(value.highBelowBps), critical: formatBps(value.criticalBelowBps) })}</p>
    </Shell>
  );
}

/** Required, no default (Stage 3a): empty with a warning until an MD sets it; loan requests are refused meanwhile. */
export function ApprovalLimitsForm({ value, meta }: { value: { ohMaxPaise: string } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.approval');
  return (
    <Shell settingKey="approval.limits" meta={meta} build={(fd) => ({ ohMaxPaise: paise(fd, 'ohMax') })}>
      {value === null && <Alert tone="warn">{t('notSet')}</Alert>}
      <Field label={t('ohMax')} htmlFor="ap-oh"><Input id="ap-oh" name="ohMax" inputMode="decimal" defaultValue={value ? rupees(value.ohMaxPaise) : ''} className="max-w-xs" /></Field>
    </Shell>
  );
}

export function CashLimitsForm({ value, meta }: { value: { receiptBlockAtPaise: string; loanCashBlockAtPaise: string }; meta: SettingMeta }) {
  const t = useTranslations('settings.cash');
  return (
    <Shell settingKey="cash.limits" meta={meta} build={(fd) => ({ receiptBlockAtPaise: paise(fd, 'receipt'), loanCashBlockAtPaise: paise(fd, 'loan') })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('receiptBlockAt')} htmlFor="cash-r"><Input id="cash-r" name="receipt" inputMode="decimal" defaultValue={rupees(value.receiptBlockAtPaise)} /></Field>
        <Field label={t('loanCashBlockAt')} htmlFor="cash-l"><Input id="cash-l" name="loan" inputMode="decimal" defaultValue={rupees(value.loanCashBlockAtPaise)} /></Field>
      </div>
    </Shell>
  );
}

export function PuritiesForm({ value, meta }: { value: { ppt: number; label: string }[]; meta: SettingMeta }) {
  const t = useTranslations('settings.purities');
  const tc = useTranslations('common');
  const int = useInt();
  const [rows, setRows] = useRows(value, meta.version);
  return (
    <Shell settingKey="gold.purities" meta={meta} build={(fd) => rows.map((r) => ({ ppt: int(fd, `ppt-${r.key}`, t('ppt')), label: s(fd, `label-${r.key}`) }))}>
      <div className="space-y-2">
        {rows.map((r) => (
          <div key={r.key} className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[8rem_1fr_auto]">
            <Field label={t('ppt')} htmlFor={`ppt-${r.key}`}><Input id={`ppt-${r.key}`} name={`ppt-${r.key}`} inputMode="numeric" defaultValue={r.ppt} /></Field>
            <Field label={t('label')} htmlFor={`label-${r.key}`}><Input id={`label-${r.key}`} name={`label-${r.key}`} defaultValue={r.label} /></Field>
            <Button variant="ghost" className="w-full sm:w-auto" onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>{tc('remove')}</Button>
          </div>
        ))}
        <Button variant="secondary" className="w-full sm:w-auto" onClick={() => setRows([...rows, { ppt: 0, label: '', key: Date.now() }])}>{t('add')}</Button>
      </div>
    </Shell>
  );
}

interface SeriesRow { concernCode: string; loanType: (typeof LOAN_TYPES)[number]; prefix: string; nextNumber: number; padding: number }

export function LoanSeriesForm({ value, meta, concernCodes }: { value: SeriesRow[]; meta: SettingMeta; concernCodes: string[] }) {
  const t = useTranslations('settings.series');
  const tl = useTranslations('loanTypes');
  const tc = useTranslations('common');
  const int = useInt();
  const [rows, setRows] = useRows(value, meta.version);
  return (
    <Shell
      settingKey="loan.series"
      meta={meta}
      build={(fd) => rows.map((r) => ({
        concernCode: s(fd, `c-${r.key}`), loanType: s(fd, `t-${r.key}`), prefix: s(fd, `p-${r.key}`).toUpperCase(),
        nextNumber: int(fd, `n-${r.key}`, t('nextNumber')), padding: int(fd, `d-${r.key}`, t('padding')),
      }))}
    >
      <div className="space-y-3">
        {rows.length === 0 && <p className="text-sm text-muted">{t('empty')}</p>}
        {rows.map((r) => (
          <div key={r.key} className="grid grid-cols-1 gap-3 sm:grid-cols-[7rem_8rem_7rem_8rem_5rem_auto] sm:items-end">
            <Field label={t('concern')} htmlFor={`c-${r.key}`}>
              <Select id={`c-${r.key}`} name={`c-${r.key}`} defaultValue={r.concernCode}>{concernCodes.map((c) => <option key={c}>{c}</option>)}</Select>
            </Field>
            <Field label={t('loanType')} htmlFor={`t-${r.key}`}>
              <Select id={`t-${r.key}`} name={`t-${r.key}`} defaultValue={r.loanType}>{LOAN_TYPES.map((lt) => <option key={lt} value={lt}>{tl(lt)}</option>)}</Select>
            </Field>
            <Field label={t('prefix')} htmlFor={`p-${r.key}`}><Input id={`p-${r.key}`} name={`p-${r.key}`} defaultValue={r.prefix} /></Field>
            <Field label={t('nextNumber')} htmlFor={`n-${r.key}`}><Input id={`n-${r.key}`} name={`n-${r.key}`} inputMode="numeric" defaultValue={r.nextNumber} /></Field>
            <Field label={t('padding')} htmlFor={`d-${r.key}`}><Input id={`d-${r.key}`} name={`d-${r.key}`} inputMode="numeric" defaultValue={r.padding} /></Field>
            <Button variant="ghost" className="w-full sm:w-auto" onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>{tc('remove')}</Button>
          </div>
        ))}
        <Button
          variant="secondary"
          className="w-full sm:w-auto"
          onClick={() => setRows([...rows, { concernCode: concernCodes[0] ?? '', loanType: 'GOLD', prefix: '', nextNumber: 1, padding: 0, key: Date.now() }])}
        >
          {t('add')}
        </Button>
      </div>
    </Shell>
  );
}

export function TemplatesForm({ value, meta, placeholders }: { value: { reminder: string }; meta: SettingMeta; placeholders: readonly string[] }) {
  const t = useTranslations('settings.templates');
  const sample = t.raw('sample') as Record<string, string>;
  const [saved, setSaved] = useState({ version: meta.version, text: value.reminder });
  const [text, setText] = useState(value.reminder);
  // Show the newly saved text after a save.
  if (saved.version !== meta.version) {
    setSaved({ version: meta.version, text: value.reminder });
    setText(value.reminder);
  }
  const preview = text.replace(/\{(\w+)\}/g, (m, k: string) => (Object.hasOwn(sample, k) ? sample[k]! : m));
  return (
    <Shell settingKey="whatsapp.templates" meta={meta} build={() => ({ reminder: text })}>
      <Field label={t('reminder')} htmlFor="tpl-reminder" hint={t('placeholders', { list: placeholders.map((p) => `{${p}}`).join(' ') })}>
        <Textarea id="tpl-reminder" value={text} onChange={(e) => setText(e.target.value)} rows={4} />
      </Field>
      <div className="rounded-lg bg-sunken p-3 text-sm">
        <p className="mb-1 text-xs uppercase tracking-wide text-muted">{t('preview')}</p>
        <p>{preview}</p>
      </div>
    </Shell>
  );
}

type SlaValue = { approvalOh: number; approvalMd: number; takeoverOpen: number; goldInTransit: number; appraisalCheck: number; payoutPrepare: number; payoutCheck: number };

export function SlaForm({ value, meta }: { value: SlaValue; meta: SettingMeta }) {
  const t = useTranslations('settings.sla');
  const int = useInt();
  // goldInTransit (replaced by custody.transitAlert, Stage 4 — plan §9.4) and takeoverOpen (replaced by the required
  // takeover.escalation, Stage 5 — plan §9.9) are no longer read: hidden here, their saved values are sent back unchanged so
  // the setting still validates (HIDDEN_SLA_FIELDS).
  const keys = ['approvalOh', 'approvalMd', 'appraisalCheck', 'payoutPrepare', 'payoutCheck'] as const;
  return (
    <Shell settingKey="sla.hours" meta={meta} build={(fd) => ({
      ...Object.fromEntries(keys.map((k) => [k, int(fd, k, t(k))])), goldInTransit: value.goldInTransit, takeoverOpen: value.takeoverOpen,
    })}>
      <div className="grid gap-4 sm:grid-cols-2">
        {keys.map((k) => (
          <Field key={k} label={t(k)} htmlFor={`sla-${k}`}><Input id={`sla-${k}`} name={k} inputMode="numeric" defaultValue={value[k]} /></Field>
        ))}
      </div>
    </Shell>
  );
}

/** Stage 2 limits (decisions 30 Nov): whole numbers, each with what it limits; bounds are checked by the server. */
export function CustomerLimitsForm({ value, meta }: {
  value: { revealsPerDay: number; dedupeChecksPerHour: number; phonesPerCustomer: number; aiReadsPerHour: number }; meta: SettingMeta;
}) {
  const t = useTranslations('settings.limits');
  const int = useInt();
  const keys = ['revealsPerDay', 'dedupeChecksPerHour', 'phonesPerCustomer', 'aiReadsPerHour'] as const;
  return (
    <Shell settingKey="customers.limits" meta={meta} build={(fd) => Object.fromEntries(keys.map((k) => [k, int(fd, k, t(k))]))}>
      <div className="grid gap-4 sm:grid-cols-2">
        {keys.map((k) => (
          <Field key={k} label={t(k)} htmlFor={`limits-${k}`} hint={t(`${k}Hint`)}>
            <Input id={`limits-${k}`} name={k} inputMode="numeric" defaultValue={value[k]} />
          </Field>
        ))}
      </div>
    </Shell>
  );
}

export function DefaultLanguageForm({ value, meta }: { value: CustomerLanguage; meta: SettingMeta }) {
  const t = useTranslations('settings.language');
  return (
    <Shell settingKey="customers.defaultLanguage" meta={meta} build={(fd) => s(fd, 'language')}>
      <Field label={t('label')} htmlFor="default-language">
        <Select id="default-language" name="language" defaultValue={value} className="max-w-xs">
          {CUSTOMER_LANGUAGES.map((l) => <option key={l} value={l}>{t(l)}</option>)}
        </Select>
      </Field>
    </Shell>
  );
}

/**
 * A choice with no default (decision 30 Nov: money-changing settings have no silent default): neither option is ticked
 * until an MD saves one, and saving without a choice is refused here (and by the server).
 */
function Choice<V extends string>({ name, legend, options, value, notChosen }: {
  name: string; legend: string; options: { value: V; label: string }[]; value: V | null; notChosen: string;
}) {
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

export function FlaggedLoanPolicyForm({ value, meta }: { value: 'BLOCK' | 'WARN' | null; meta: SettingMeta }) {
  const t = useTranslations('settings.flaggedLoans');
  return (
    <Shell settingKey="customers.flaggedLoanPolicy" meta={meta} build={(fd) => {
      const v = s(fd, 'policy');
      if (v !== 'BLOCK' && v !== 'WARN') throw new Error(t('choose'));
      return v;
    }}>
      <Choice name="policy" legend={t('legend')} value={value} notChosen={t('notChosen')}
        options={[{ value: 'BLOCK', label: t('BLOCK') }, { value: 'WARN', label: t('WARN') }]} />
    </Shell>
  );
}

export function UploaderMayVerifyForm({ value, meta }: { value: boolean | null; meta: SettingMeta }) {
  const t = useTranslations('settings.selfVerify');
  return (
    <Shell settingKey="documents.uploaderMayVerify" meta={meta} build={(fd) => {
      const v = s(fd, 'allowed');
      if (v !== 'yes' && v !== 'no') throw new Error(t('choose'));
      return v === 'yes';
    }}>
      <Choice name="allowed" legend={t('legend')} value={value === null ? null : value ? 'yes' : 'no'} notChosen={t('notChosen')}
        options={[{ value: 'yes', label: t('yes') }, { value: 'no', label: t('no') }]} />
    </Shell>
  );
}

export function ImportRetentionForm({ value, meta }: { value: number; meta: SettingMeta }) {
  const t = useTranslations('settings.importRetention');
  const int = useInt();
  return (
    <Shell settingKey="imports.rowDataRetentionDays" meta={meta} build={(fd) => int(fd, 'days', t('label'))}>
      <Field label={t('label')} htmlFor="import-retention">
        <Input id="import-retention" name="days" inputMode="numeric" defaultValue={value} className="max-w-xs" />
      </Field>
    </Shell>
  );
}
