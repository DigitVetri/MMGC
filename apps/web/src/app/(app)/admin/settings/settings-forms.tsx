'use client';
import { useState, type ReactNode } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { CUSTOMER_LANGUAGES, LOAN_TYPES, LTV_BAND_PRESETS, PROFIT_SUGGESTED_LOSS_BPS, formatBps, formatINR, parsePercentToBps, parseRupees, NOTICE_DELIVERY_MODES, RECOVERY_STEP_KINDS, type CustomerLanguage } from '@mmgc/domain';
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

/**
 * Stage 6 (PO 1 Dec): 3 or 4 ascending LTV limits (4 or 5 bands), each band named. Required, no default: two presets fill
 * the fields (neither is preselected); the MD may change any value before saving.
 */
export function LtvBandsForm({ value, meta }: { value: { limitsBps: number[]; labels: string[] } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.ltv');
  const pct = (b: number) => formatBps(b).replace('%', '');
  // A preset fills the fields until the next save; after a save the form shows what was saved.
  const [filled, setFilled] = useState<{ version: number | null; round: number; limits: string[]; labels: string[] } | null>(null);
  const saved = { limits: (value?.limitsBps ?? []).map(pct), labels: value?.labels ?? [] };
  const v = filled && filled.version === meta.version ? filled : saved;
  const round = filled && filled.version === meta.version ? filled.round : 0;
  const preset = (p: keyof typeof LTV_BAND_PRESETS) => {
    setFilled((f) => ({ version: meta.version, round: (f?.round ?? 0) + 1, limits: LTV_BAND_PRESETS[p].limitsBps.map(pct), labels: [...LTV_BAND_PRESETS[p].labels] }));
  };
  const build = (fd: FormData) => {
    const limits = [0, 1, 2, 3].map((i) => s(fd, `limit${i}`).trim()).filter((x) => x !== '');
    const labels = [0, 1, 2, 3, 4].map((i) => s(fd, `label${i}`).trim()).slice(0, limits.length + 1);
    return { limitsBps: limits.map((x) => parsePercentToBps(x)), labels };
  };
  return (
    <Shell settingKey="ltv.bands" meta={meta} build={build}>
      {value === null && <Alert tone="warn">{t('notSet')}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={() => preset('PO_FIVE')}>{t('presetFive')}</Button>
        <Button type="button" variant="secondary" onClick={() => preset('PDF_FOUR')}>{t('presetFour')}</Button>
      </div>
      <p className="text-xs text-muted">{t('help')}</p>
      <div key={round} className="grid gap-3 sm:grid-cols-5">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="space-y-2">
            <Field label={t('bandName', { n: i + 1 })} htmlFor={`ltv-l${i}`}><Input id={`ltv-l${i}`} name={`label${i}`} defaultValue={v.labels[i] ?? ''} maxLength={30} /></Field>
            {i < 4 && <Field label={t('limit', { n: i + 1 })} htmlFor={`ltv-x${i}`}><Input id={`ltv-x${i}`} name={`limit${i}`} inputMode="decimal" defaultValue={v.limits[i] ?? ''} /></Field>}
          </div>
        ))}
      </div>
    </Shell>
  );
}

/** Stage 6: what counts as owed in LTV, and a cut from the gold's value for selling it. Required, no default. */
export function RiskBasisForm({ value, meta }: { value: { owed: string; sellingDeductionBps: number } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.risk');
  return (
    <Shell settingKey="risk.ltvBasis" meta={meta} build={(fd) => ({ owed: s(fd, 'owed'), sellingDeductionBps: parsePercentToBps(s(fd, 'deduction').trim() || '0') })}>
      {value === null && <Alert tone="warn">{t('basisNotSet')}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('owed')} htmlFor="risk-owed">
          <Select id="risk-owed" name="owed" defaultValue={value?.owed ?? ''}>
            <option value="" disabled>{t('choose')}</option>
            {(['PRINCIPAL_ONLY', 'PRINCIPAL_INTEREST_PENAL', 'ALL_INCLUDING_CHARGES'] as const).map((o) => <option key={o} value={o}>{t(`owedOptions.${o}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('deduction')} htmlFor="risk-ded" hint={t('deductionHint')}>
          <Input id="risk-ded" name="deduction" inputMode="decimal" defaultValue={value ? formatBps(value.sellingDeductionBps).replace('%', '') : ''} />
        </Field>
      </div>
    </Shell>
  );
}

/** Stage 6: per loan or per customer drives bands, tasks and margin calls. Required, no default. */
export function RiskScopeForm({ value, meta }: { value: string | null; meta: SettingMeta }) {
  const t = useTranslations('settings.risk');
  return (
    <Shell settingKey="risk.ltvScope" meta={meta} build={(fd) => s(fd, 'scope')}>
      {value === null && <Alert tone="warn">{t('scopeNotSet')}</Alert>}
      <Field label={t('scope')} htmlFor="risk-scope">
        <Select id="risk-scope" name="scope" defaultValue={value ?? ''} className="max-w-md">
          <option value="" disabled>{t('choose')}</option>
          <option value="EACH_LOAN">{t('scopeOptions.EACH_LOAN')}</option>
          <option value="CUSTOMER_TOTAL">{t('scopeOptions.CUSTOMER_TOTAL')}</option>
        </Select>
      </Field>
    </Shell>
  );
}

/** Stage 6: DigitalVetri defaults — the rate deadline, the nightly revaluation time and the band-task repeat. */
export function RiskOperationsForm({ value, meta }: { value: { rateMissingAlertAt: string; nightlyRevaluationAt: string; bandTaskRepeatDays: number }; meta: SettingMeta }) {
  const t = useTranslations('settings.risk');
  return (
    <Shell settingKey="risk.operations" meta={meta} build={(fd) => ({ rateMissingAlertAt: s(fd, 'rateAt'), nightlyRevaluationAt: s(fd, 'nightAt'), bandTaskRepeatDays: Number(s(fd, 'repeat')) })}>
      <p className="text-xs text-muted">{t('dvDefault')}</p>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('rateAt')} htmlFor="risk-rate"><Input id="risk-rate" name="rateAt" type="time" defaultValue={value.rateMissingAlertAt} /></Field>
        <Field label={t('nightAt')} htmlFor="risk-night"><Input id="risk-night" name="nightAt" type="time" defaultValue={value.nightlyRevaluationAt} /></Field>
        <Field label={t('repeat')} htmlFor="risk-repeat"><Input id="risk-repeat" name="repeat" type="number" min={1} max={30} defaultValue={value.bandTaskRepeatDays} /></Field>
      </div>
    </Shell>
  );
}

/** Stage 6 · B (DV 6.092–6.098): the collectors' morning list. DigitalVetri defaults. */
export function CollectionListForm({ value, meta }: { value: { readyBy: string; joinAfterDueDays: number; emiJoinAfterDays: number; capPerCollector: number; contactEveryDays: number; visitAfterCalls: number; visitAfterDays: number; weights: { amountPct: number; daysPct: number; ltvPct: number } }; meta: SettingMeta }) {
  const t = useTranslations('collection.settings');
  const n = (fd: FormData, k: string) => Number(s(fd, k));
  const build = (fd: FormData) => ({
    readyBy: s(fd, 'readyBy'), joinAfterDueDays: n(fd, 'joinAfterDueDays'), emiJoinAfterDays: n(fd, 'emiJoinAfterDays'), capPerCollector: n(fd, 'capPerCollector'),
    contactEveryDays: n(fd, 'contactEveryDays'), visitAfterCalls: n(fd, 'visitAfterCalls'), visitAfterDays: n(fd, 'visitAfterDays'),
    weights: { amountPct: n(fd, 'amountPct'), daysPct: n(fd, 'daysPct'), ltvPct: n(fd, 'ltvPct') },
  });
  const num = (k: keyof typeof value & string, v: number) => (
    <Field key={k} label={t(k)} htmlFor={`cl-${k}`}><Input id={`cl-${k}`} name={k} type="number" min={0} defaultValue={v} /></Field>
  );
  return (
    <Shell settingKey="collection.list" meta={meta} build={build}>
      <p className="text-xs text-muted">{t('dvDefault')}</p>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('readyBy')} htmlFor="cl-readyBy"><Input id="cl-readyBy" name="readyBy" type="time" defaultValue={value.readyBy} /></Field>
        {num('joinAfterDueDays', value.joinAfterDueDays)}
        {num('emiJoinAfterDays', value.emiJoinAfterDays)}
        {num('capPerCollector', value.capPerCollector)}
        {num('contactEveryDays', value.contactEveryDays)}
        {num('visitAfterCalls', value.visitAfterCalls)}
        {num('visitAfterDays', value.visitAfterDays)}
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('weights')}</legend>
        <div className="grid gap-4 sm:grid-cols-3">
          {(['amountPct', 'daysPct', 'ltvPct'] as const).map((k) => (
            <Field key={k} label={t(k)} htmlFor={`cl-${k}`}><Input id={`cl-${k}`} name={k} type="number" min={0} max={100} defaultValue={value.weights[k]} /></Field>
          ))}
        </div>
      </fieldset>
    </Shell>
  );
}

/** Stage 6 · D: when reminders are queued (DV 6.044–6.053). */
export function RemindersScheduleForm({ value, meta }: { value: { beforeDueDays: number; onDue: boolean; overdueEveryDays: number; overdueUntilDays: number; maturityDaysBefore: number[]; buildAt: string }; meta: SettingMeta }) {
  const t = useTranslations('reminders.settings');
  const build = (fd: FormData) => ({
    beforeDueDays: Number(s(fd, 'beforeDueDays')), onDue: fd.get('onDue') === 'on', overdueEveryDays: Number(s(fd, 'overdueEveryDays')),
    overdueUntilDays: Number(s(fd, 'overdueUntilDays')), buildAt: s(fd, 'buildAt'),
    maturityDaysBefore: s(fd, 'maturityDaysBefore').split(',').map((x) => x.trim()).filter(Boolean).map(Number),
  });
  return (
    <Shell settingKey="reminders.schedule" meta={meta} build={build}>
      <p className="text-xs text-muted">{t('fromProposal')}</p>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('beforeDueDays')} htmlFor="rs-before"><Input id="rs-before" name="beforeDueDays" type="number" min={0} defaultValue={value.beforeDueDays} /></Field>
        <Field label={t('overdueEveryDays')} htmlFor="rs-every"><Input id="rs-every" name="overdueEveryDays" type="number" min={1} defaultValue={value.overdueEveryDays} /></Field>
        <Field label={t('overdueUntilDays')} htmlFor="rs-until"><Input id="rs-until" name="overdueUntilDays" type="number" min={0} defaultValue={value.overdueUntilDays} /></Field>
        <Field label={t('maturityDaysBefore')} htmlFor="rs-mat"><Input id="rs-mat" name="maturityDaysBefore" defaultValue={value.maturityDaysBefore.join(', ')} /></Field>
        <Field label={t('buildAt')} htmlFor="rs-at"><Input id="rs-at" name="buildAt" type="time" defaultValue={value.buildAt} /></Field>
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="onDue" defaultChecked={value.onDue} /> {t('onDue')}</label>
    </Shell>
  );
}

/** Stage 6 · C: promises and follow-ups (DV 6.120–6.130; DigitalVetri suggestions). */
export function CollectionPromisesForm({ value, meta }: { value: { maxDaysAhead: number; noTimeMeans: string; graceHours: number; mustCoverInterest: boolean; perMonthBeforeEscalation: number; brokenToDeptHead: number; brokenToOh: number; followUpHours: number; paymentTraceHours: number; disputeComplaintDays: number }; meta: SettingMeta }) {
  const t = useTranslations('collection.settings.promises');
  const keys = ['maxDaysAhead', 'graceHours', 'perMonthBeforeEscalation', 'brokenToDeptHead', 'brokenToOh', 'followUpHours', 'paymentTraceHours', 'disputeComplaintDays'] as const;
  const build = (fd: FormData) => ({
    ...Object.fromEntries(keys.map((k) => [k, Number(s(fd, k))])), noTimeMeans: s(fd, 'noTimeMeans'), mustCoverInterest: fd.get('mustCoverInterest') === 'on',
  });
  return (
    <Shell settingKey="collection.promises" meta={meta} build={build}>
      <p className="text-xs text-muted">{t('dvDefault')}</p>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('noTimeMeans')} htmlFor="cp-noTimeMeans"><Input id="cp-noTimeMeans" name="noTimeMeans" type="time" defaultValue={value.noTimeMeans} /></Field>
        {keys.map((k) => <Field key={k} label={t(k)} htmlFor={`cp-${k}`}><Input id={`cp-${k}`} name={k} type="number" min={0} defaultValue={value[k]} /></Field>)}
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="mustCoverInterest" defaultChecked={value.mustCoverInterest} /> {t('mustCoverInterest')}</label>
    </Shell>
  );
}

/** Stage 6 · C: which outcomes need a note; outcomes the MD adds (one per line: CODE = label). */
export function CollectionOutcomesForm({ value, meta }: { value: { noteRequiredFor: string[]; extra: { code: string; label: string }[] }; meta: SettingMeta }) {
  const t = useTranslations('collection.settings.outcomes');
  const tl = useTranslations('collection.log.outcomes');
  const builtIn = ['PAID', 'PROMISED', 'NO_ANSWER', 'SWITCHED_OFF', 'WRONG_NUMBER', 'REFUSED', 'CALL_BACK', 'VISITED', 'DISPUTES', 'SAYS_PAID', 'OTHER'];
  const build = (fd: FormData) => {
    const extra = s(fd, 'extra').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const i = l.indexOf('=');
      return i < 0 ? { code: l.toUpperCase().replace(/[^A-Z0-9_]+/g, '_'), label: l } : { code: l.slice(0, i).trim().toUpperCase(), label: l.slice(i + 1).trim() };
    });
    return { noteRequiredFor: fd.getAll('noteRequiredFor').map(String), extra };
  };
  const all = [...builtIn.map((c) => ({ code: c, label: tl(c) })), ...value.extra];
  return (
    <Shell settingKey="collection.outcomes" meta={meta} build={build}>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">{t('noteRequiredFor')}</legend>
        <div className="flex flex-wrap gap-x-4">
          {all.map((o) => (
            <label key={o.code} className="inline-flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" name="noteRequiredFor" value={o.code} defaultChecked={value.noteRequiredFor.includes(o.code)} /> {o.label}
            </label>
          ))}
        </div>
      </fieldset>
      <Field label={t('extra')} htmlFor="co-extra" hint={t('extraHint')}>
        <Textarea id="co-extra" name="extra" rows={3} defaultValue={value.extra.map((x) => `${x.code} = ${x.label}`).join('\n')} />
      </Field>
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

/** Stage 6 · F: what may be waived and the caps (MMGC 6.192, 6.195, 6.196 — required, no default). */
export function WaiverLimitsForm({ value, meta }: { value: { items: ('INTEREST' | 'PENAL')[]; maxShareOfDueBps: number | null; maxPerCustomerYearPaise: string | null } | null; meta: SettingMeta }) {
  const t = useTranslations('waivers.settings');
  const build = (fd: FormData) => ({
    items: (['INTEREST', 'PENAL'] as const).filter((k) => fd.get(`wl-${k}`) === 'on'),
    maxShareOfDueBps: s(fd, 'maxShare').trim() === '' ? null : Math.round(Number(s(fd, 'maxShare')) * 100),
    maxPerCustomerYearPaise: s(fd, 'perYear').trim() === '' ? null : paise(fd, 'perYear'),
  });
  return (
    <Shell settingKey="waivers.limits" meta={meta} build={build}>
      {value === null && <Alert tone="warn">{t('intro')}</Alert>}
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('items')}</legend>
        {(['INTEREST', 'PENAL'] as const).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name={`wl-${k}`} defaultChecked={value?.items.includes(k) ?? false} /> {t(k)}</label>
        ))}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('maxShare')} htmlFor="wl-share" hint={t('maxShareHint')}>
          <Input id="wl-share" name="maxShare" inputMode="decimal" defaultValue={value?.maxShareOfDueBps == null ? '' : String(value.maxShareOfDueBps / 100)} />
        </Field>
        <Field label={t('perYear')} htmlFor="wl-year" hint={t('perYearHint')}>
          <Input id="wl-year" name="perYear" inputMode="decimal" defaultValue={value?.maxPerCustomerYearPaise ? rupees(value.maxPerCustomerYearPaise) : ''} />
        </Field>
      </div>
    </Shell>
  );
}

/** Stage 6 · F: who approves a waiver by amount (MMGC 6.194 — required, no default). */
export function WaiverApprovalsForm({ value, meta }: { value: { ohMaxPaise: string } | null; meta: SettingMeta }) {
  const t = useTranslations('waivers.settings');
  return (
    <Shell settingKey="waivers.approvals" meta={meta} build={(fd) => ({ ohMaxPaise: paise(fd, 'ohMax') })}>
      <Field label={t('ohMax')} htmlFor="wa-oh"><Input id="wa-oh" name="ohMax" inputMode="decimal" defaultValue={value ? rupees(value.ohMaxPaise) : ''} className="max-w-xs" /></Field>
    </Shell>
  );
}

/** Stage 6 · F: how long an approved waiver stays usable (DV 6.201, DigitalVetri suggestion 7 days). */
export function WaiverValidityForm({ value, meta }: { value: number; meta: SettingMeta }) {
  const t = useTranslations('waivers.settings');
  return (
    <Shell settingKey="waivers.validityDays" meta={meta} build={(fd) => Number(s(fd, 'days'))}>
      <Field label={t('validity')} htmlFor="wv-days"><Input id="wv-days" name="days" type="number" min={1} max={60} defaultValue={value} className="max-w-xs" /></Field>
    </Shell>
  );
}

const pct = (bps: number | undefined) => (bps === undefined ? '' : String(bps / 100));
const bpsOf = (fd: FormData, k: string) => Math.round(Number(s(fd, k)) * 100);

/** Stage 6 · E1 (6.131 — required): which band raises a margin call. None preselected. */
export function MarginCallTriggerForm({ value, meta }: { value: { kind: 'TOP_BAND' | 'TOP_TWO_BANDS' } | { kind: 'LTV_AT_LEAST'; ltvBps: number } | null; meta: SettingMeta }) {
  const t = useTranslations('marginCalls.settings');
  const build = (fd: FormData) => (s(fd, 'mcTrigger') === 'LTV_AT_LEAST' ? { kind: 'LTV_AT_LEAST', ltvBps: bpsOf(fd, 'mcTriggerPct') } : { kind: s(fd, 'mcTrigger') });
  return (
    <Shell settingKey="marginCall.trigger" meta={meta} build={build}>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('trigger')}</legend>
        {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
        {(['TOP_BAND', 'TOP_TWO_BANDS', 'LTV_AT_LEAST'] as const).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="mcTrigger" value={k} required defaultChecked={value?.kind === k} /> {t(k)}</label>
        ))}
        <Input aria-label={t('LTV_AT_LEAST')} name="mcTriggerPct" inputMode="decimal" className="max-w-32" defaultValue={value?.kind === 'LTV_AT_LEAST' ? pct(value.ltvBps) : ''} />
      </fieldset>
    </Shell>
  );
}

/** Stage 6 · E1 (6.132 — required): the level a call must bring the loan back below. */
export function MarginCallCureForm({ value, meta }: { value: { kind: 'SAFE_BAND' } | { kind: 'LTV_BELOW'; ltvBps: number } | null; meta: SettingMeta }) {
  const t = useTranslations('marginCalls.settings');
  const build = (fd: FormData) => (s(fd, 'mcCure') === 'LTV_BELOW' ? { kind: 'LTV_BELOW', ltvBps: bpsOf(fd, 'mcCurePct') } : { kind: s(fd, 'mcCure') });
  return (
    <Shell settingKey="marginCall.cure" meta={meta} build={build}>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('cure')}</legend>
        {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
        {(['SAFE_BAND', 'LTV_BELOW'] as const).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="mcCure" value={k} required defaultChecked={value?.kind === k} /> {t(k)}</label>
        ))}
        <Input aria-label={t('LTV_BELOW')} name="mcCurePct" inputMode="decimal" className="max-w-32" defaultValue={value?.kind === 'LTV_BELOW' ? pct(value.ltvBps) : ''} />
      </fieldset>
    </Shell>
  );
}

type MarginTerms = { deadlineDays: number; extension: { by: 'OH' | 'MD'; maxDays: number }; onLapse: { kind: 'SECOND_NOTICE'; days: number } | { kind: 'RECOVERY' } | { kind: 'MD_DECIDES' } };
/** Stage 6 · E1 (6.135, 6.142–6.144 — required): days, extensions, what follows a missed deadline. */
export function MarginCallTermsForm({ value, meta }: { value: MarginTerms | null; meta: SettingMeta }) {
  const t = useTranslations('marginCalls.settings');
  const build = (fd: FormData) => ({
    deadlineDays: Number(s(fd, 'mcDays')),
    extension: { by: s(fd, 'mcExtBy'), maxDays: Number(s(fd, 'mcExtMax')) },
    onLapse: s(fd, 'mcLapse') === 'SECOND_NOTICE' ? { kind: 'SECOND_NOTICE', days: Number(s(fd, 'mcLapseDays')) } : { kind: s(fd, 'mcLapse') },
  });
  return (
    <Shell settingKey="marginCall.terms" meta={meta} build={build}>
      {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('deadlineDays')} htmlFor="mc-days"><Input id="mc-days" name="mcDays" type="number" min={1} max={90} required defaultValue={value?.deadlineDays ?? ''} /></Field>
        <Field label={t('extensionBy')} htmlFor="mc-ext-by">
          <Select id="mc-ext-by" name="mcExtBy" required defaultValue={value?.extension.by ?? ''}>
            <option value="" disabled>{t('choose')}</option><option value="OH">{t('OH')}</option><option value="MD">{t('MD')}</option>
          </Select>
        </Field>
        <Field label={t('maxDays')} htmlFor="mc-ext-max"><Input id="mc-ext-max" name="mcExtMax" type="number" min={0} max={90} required defaultValue={value?.extension.maxDays ?? ''} /></Field>
      </div>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('onLapse')}</legend>
        {(['SECOND_NOTICE', 'RECOVERY', 'MD_DECIDES'] as const).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="mcLapse" value={k} required defaultChecked={value?.onLapse.kind === k} /> {t(k)}</label>
        ))}
        <Field label={t('secondDays')} htmlFor="mc-lapse-days">
          <Input id="mc-lapse-days" name="mcLapseDays" type="number" min={1} max={90} className="max-w-32" defaultValue={value?.onLapse.kind === 'SECOND_NOTICE' ? value.onLapse.days : ''} />
        </Field>
      </fieldset>
    </Shell>
  );
}

/** Stage 6 · E1 (DV 6.136, DigitalVetri suggestion): the OH approves each notice, or notices go without approval. */
export function MarginCallNoticeApprovalForm({ value, meta }: { value: 'OH_APPROVES' | 'AUTOMATIC'; meta: SettingMeta }) {
  const t = useTranslations('marginCalls.settings');
  return (
    <Shell settingKey="marginCall.noticeApproval" meta={meta} build={(fd) => s(fd, 'mcApproval')}>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('noticeApproval')}</legend>
        {(['OH_APPROVES', 'AUTOMATIC'] as const).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="mcApproval" value={k} defaultChecked={value === k} /> {t(k)}</label>
        ))}
      </fieldset>
    </Shell>
  );
}

type RecoveryStepValue = { kind: string; name: string | null; minDaysAfterPrevious: number };
/** Stage 6 · E2 (6.150 / 6.156 — required): the recovery steps in order and the least days after the step before. */
export function RecoveryProcessForm({ value, meta }: { value: { steps: RecoveryStepValue[] } | null; meta: SettingMeta }) {
  const t = useTranslations('recovery');
  const at = (k: string) => value?.steps.findIndex((x) => x.kind === k) ?? -1;
  const build = (fd: FormData) => ({
    steps: RECOVERY_STEP_KINDS.filter((k) => fd.get(`rp-use-${k}`) === 'on')
      .map((k) => ({ kind: k, order: Number(s(fd, `rp-order-${k}`) || 99), name: k === 'OTHER' ? s(fd, 'rp-name-OTHER').trim() || null : null, minDaysAfterPrevious: Number(s(fd, `rp-days-${k}`) || 0) }))
      .sort((a, b) => a.order - b.order)
      .map(({ order: _o, ...x }) => x),
  });
  return (
    <Shell settingKey="recovery.process" meta={meta} build={build}>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('settings.process')}</legend>
        <p className="text-xs text-muted">{t('settings.processHelp')}</p>
        {value === null && <p className="text-xs text-muted">{t('settings.notSet')}</p>}
        <div className="overflow-x-auto">
          <table className="text-sm">
            <thead className="text-left text-muted"><tr><th className="px-2 py-1" /><th className="px-2 py-1 font-medium">{t('settings.order')}</th><th className="px-2 py-1 font-medium">{t('settings.days')}</th></tr></thead>
            <tbody>
              {RECOVERY_STEP_KINDS.map((k) => {
                const i = at(k);
                const cur = i === -1 ? null : value!.steps[i]!;
                return (
                  <tr key={k}>
                    <td className="px-2 py-1">
                      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name={`rp-use-${k}`} defaultChecked={i !== -1} /> {t(`step.${k}`)}</label>
                      {k === 'OTHER' && <Input aria-label={t('settings.otherName')} name="rp-name-OTHER" maxLength={60} defaultValue={cur?.name ?? ''} />}
                    </td>
                    <td className="px-2 py-1"><Input aria-label={`${t(`step.${k}`)} — ${t('settings.order')}`} name={`rp-order-${k}`} type="number" min={1} max={15} className="w-20" defaultValue={i === -1 ? '' : i + 1} /></td>
                    <td className="px-2 py-1"><Input aria-label={`${t(`step.${k}`)} — ${t('settings.days')}`} name={`rp-days-${k}`} type="number" min={0} max={365} className="w-24" defaultValue={cur ? cur.minDaysAfterPrevious : ''} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </fieldset>
    </Shell>
  );
}

/** Stage 6 · E2 (6.153 / 6.154 — required): who opens a case; which of the customer's loans go in. */
export function RecoveryOpeningForm({ value, meta }: { value: { by: 'OH' | 'MD'; scope: 'THIS_LOAN' | 'ALL_OVERDUE' | 'ALL_LOANS' } | null; meta: SettingMeta }) {
  const t = useTranslations('recovery.settings');
  return (
    <Shell settingKey="recovery.opening" meta={meta} build={(fd) => ({ by: s(fd, 'roBy'), scope: s(fd, 'roScope') })}>
      {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('by')}</legend>
        {(['OH', 'MD'] as const).map((k) => <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="roBy" value={k} required defaultChecked={value?.by === k} /> {t(k)}</label>)}
      </fieldset>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('scope')}</legend>
        {(['THIS_LOAN', 'ALL_OVERDUE', 'ALL_LOANS'] as const).map((k) => <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="roScope" value={k} required defaultChecked={value?.scope === k} /> {t(k)}</label>)}
      </fieldset>
    </Shell>
  );
}

/** Stage 6 · E2 (6.157 — required): how notices are delivered. */
export function RecoveryNoticeDeliveryForm({ value, meta }: { value: string[] | null; meta: SettingMeta }) {
  const t = useTranslations('recovery');
  return (
    <Shell settingKey="recovery.noticeDelivery" meta={meta} build={(fd) => NOTICE_DELIVERY_MODES.filter((k) => fd.get(`rd-${k}`) === 'on')}>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('settings.delivery')}</legend>
        {value === null && <p className="text-xs text-muted">{t('settings.notSet')}</p>}
        {NOTICE_DELIVERY_MODES.map((k) => <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name={`rd-${k}`} defaultChecked={value?.includes(k) ?? false} /> {t(`delivery.${k}`)}</label>)}
      </fieldset>
    </Shell>
  );
}

/** Stage 6 · E2 (6.165 / 6.166 — required): who values the gold before a sale; the reserve price. */
export function RecoveryValuationForm({ value, meta }: { value: { valuers: 'APPRAISER' | 'INDEPENDENT' | 'BOTH'; reservePriceBps: number } | null; meta: SettingMeta }) {
  const t = useTranslations('recovery.settings');
  return (
    <Shell settingKey="recovery.valuation" meta={meta} build={(fd) => ({ valuers: s(fd, 'rvValuers'), reservePriceBps: Math.round(Number(s(fd, 'rvReserve')) * 100) })}>
      {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('valuers')}</legend>
        {(['APPRAISER', 'INDEPENDENT', 'BOTH'] as const).map((k) => <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="rvValuers" value={k} required defaultChecked={value?.valuers === k} /> {t(k)}</label>)}
      </fieldset>
      <Field label={t('reserve')} htmlFor="rv-reserve"><Input id="rv-reserve" name="rvReserve" inputMode="decimal" required className="max-w-32" defaultValue={value ? String(value.reservePriceBps / 100) : ''} /></Field>
    </Shell>
  );
}

/** Stage 6 · E2 (6.177 — required): one MD or both MDs approve the sale. */
export function RecoverySaleApprovalForm({ value, meta }: { value: 'ONE_MD' | 'BOTH_MDS' | null; meta: SettingMeta }) {
  const t = useTranslations('recovery.settings');
  return (
    <Shell settingKey="recovery.saleApproval" meta={meta} build={(fd) => s(fd, 'rsApproval')}>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('saleApproval')}</legend>
        {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
        {(['ONE_MD', 'BOTH_MDS'] as const).map((k) => <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="rsApproval" value={k} required defaultChecked={value === k} /> {t(k)}</label>)}
      </fieldset>
    </Shell>
  );
}

/** Stage 6 · E2 (6.167 / 6.169 / 6.170 — required): methods, bidders, connected buyers. */
export function RecoverySaleRulesForm({ value, meta }: { value: { methods: string[]; minBidders: number; connectedBuyers: 'NEVER' | 'BOTH_MDS' } | null; meta: SettingMeta }) {
  const t = useTranslations('recovery');
  const methods = ['AUCTION', 'QUOTES', 'OWN_STOCK'] as const;
  const build = (fd: FormData) => ({ methods: methods.filter((m) => fd.get(`sr-${m}`) === 'on'), minBidders: Number(s(fd, 'srBidders')), connectedBuyers: s(fd, 'srConnected') });
  return (
    <Shell settingKey="recovery.saleRules" meta={meta} build={build}>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('settings.saleRules')}</legend>
        {value === null && <p className="text-xs text-muted">{t('settings.notSet')}</p>}
        {methods.map((m) => <label key={m} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name={`sr-${m}`} defaultChecked={value?.methods.includes(m) ?? false} /> {t(`sale.methods.${m}`)}</label>)}
      </fieldset>
      <Field label={t('settings.minBidders')} htmlFor="sr-bidders"><Input id="sr-bidders" name="srBidders" type="number" min={1} max={50} required className="max-w-32" defaultValue={value?.minBidders ?? ''} /></Field>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('settings.connectedBuyers')}</legend>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="srConnected" value="NEVER" required defaultChecked={value?.connectedBuyers === 'NEVER'} /> {t('settings.NEVER')}</label>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="srConnected" value="BOTH_MDS" required defaultChecked={value?.connectedBuyers === 'BOTH_MDS'} /> {t('settings.BOTH_MDS_BUY')}</label>
      </fieldset>
    </Shell>
  );
}

/** Stage 6 · E2 (6.181 — required): the order the sale money is applied in. */
export function RecoveryProceedsOrderForm({ value, meta }: { value: string | null; meta: SettingMeta }) {
  const t = useTranslations('recovery.settings');
  return (
    <Shell settingKey="recovery.proceedsOrder" meta={meta} build={(fd) => s(fd, 'rpo')}>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('proceedsOrder')}</legend>
        {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
        {(['PENAL_INTEREST_PRINCIPAL', 'INTEREST_PENAL_PRINCIPAL', 'PRINCIPAL_INTEREST_PENAL'] as const).map((k) => <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="rpo" value={k} required defaultChecked={value === k} /> {t(k)}</label>)}
      </fieldset>
    </Shell>
  );
}

/** Stage 6 · E2 (6.182 / 6.184 — required): surplus refund days; what follows a shortfall. */
export function RecoveryAfterSaleForm({ value, meta }: { value: { surplusRefundDays: number; shortfall: 'LEGAL' | 'WRITE_OFF' | 'MD_DECIDES' } | null; meta: SettingMeta }) {
  const t = useTranslations('recovery.settings');
  return (
    <Shell settingKey="recovery.afterSale" meta={meta} build={(fd) => ({ surplusRefundDays: Number(s(fd, 'raDays')), shortfall: s(fd, 'raShort') })}>
      {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
      <Field label={t('surplusDays')} htmlFor="ra-days"><Input id="ra-days" name="raDays" type="number" min={1} max={365} required className="max-w-32" defaultValue={value?.surplusRefundDays ?? ''} /></Field>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('shortfall')}</legend>
        {(['LEGAL', 'WRITE_OFF', 'MD_DECIDES'] as const).map((k) => <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="raShort" value={k} required defaultChecked={value?.shortfall === k} /> {t(k)}</label>)}
      </fieldset>
    </Shell>
  );
}

/** Stage 7 · A (S7-Q1, PDF §17 — required): whether MMGC pledges gold at all, with which kinds of lender, on whose advice. */
export function PledgingEnabledForm({ value, meta }: { value: { enabled: boolean; allowedInstitutionTypes: string[]; advisorNote: string } | null; meta: SettingMeta }) {
  const t = useTranslations('funding.settings');
  const build = (fd: FormData) => ({ enabled: s(fd, 'plEnabled') === 'yes', allowedInstitutionTypes: fd.getAll('plTypes').map(String), advisorNote: s(fd, 'plNote') });
  return (
    <Shell settingKey="pledging.enabled" meta={meta} build={build}>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('pledging')}</legend>
        {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
        {(['yes', 'no'] as const).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="radio" name="plEnabled" value={k} required defaultChecked={value !== null && value.enabled === (k === 'yes')} /> {t(`pledging_${k}`)}
          </label>
        ))}
      </fieldset>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('types')}</legend>
        {(['BANK', 'NBFC', 'PAWN_BROKER'] as const).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="plTypes" value={k} defaultChecked={value?.allowedInstitutionTypes.includes(k)} /> {t(`type.${k}`)}</label>
        ))}
      </fieldset>
      <Field label={t('advisorNote')} htmlFor="pl-note" hint={t('advisorHint')}><Textarea id="pl-note" name="plNote" rows={2} maxLength={1000} defaultValue={value?.advisorNote ?? ''} required /></Field>
    </Shell>
  );
}

/** Stage 7 · A (7#8 — required): who approves adding an IPM member or raising their limits; how a cut is made. */
export function IpmApprovalsForm({ value, meta }: { value: { ohMaxPaise: string; oneMdMaxPaise: string; cutLimit: 'SAME_AS_RAISE' | 'IMMEDIATE_BY_OH_OR_MD' } | null; meta: SettingMeta }) {
  const t = useTranslations('funding.settings');
  const build = (fd: FormData) => ({ ohMaxPaise: paise(fd, 'ipmOh'), oneMdMaxPaise: paise(fd, 'ipmMd'), cutLimit: s(fd, 'ipmCut') });
  return (
    <Shell settingKey="ipm.approvals" meta={meta} build={build}>
      {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('ohMax')} htmlFor="ipm-oh"><Input id="ipm-oh" name="ipmOh" inputMode="decimal" required defaultValue={value ? rupees(value.ohMaxPaise) : ''} /></Field>
        <Field label={t('oneMdMax')} htmlFor="ipm-md" hint={t('oneMdHint')}><Input id="ipm-md" name="ipmMd" inputMode="decimal" required defaultValue={value ? rupees(value.oneMdMaxPaise) : ''} /></Field>
      </div>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('cut')}</legend>
        {(['SAME_AS_RAISE', 'IMMEDIATE_BY_OH_OR_MD'] as const).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="ipmCut" value={k} required defaultChecked={value?.cutLimit === k} /> {t(`cut_${k}`)}</label>
        ))}
      </fieldset>
    </Shell>
  );
}

// ---------------------------------------------------------------- Stage 7 · B: pledge rules (each required, no default)

const Radios = ({ name, options, value, label, t }: { name: string; options: readonly string[]; value: string | undefined; label: string; t: (k: string) => string }) => (
  <fieldset className="space-y-1">
    <legend className="text-sm font-medium">{label}</legend>
    {options.map((k) => (
      <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name={name} value={k} required defaultChecked={value === k} /> {t(`${name}_${k}`)}</label>
    ))}
  </fieldset>
);

export function PledgeConsentForm({ value, meta }: { value: { customerLots: string } | null; meta: SettingMeta }) {
  const t = useTranslations('funding.settings');
  return (
    <Shell settingKey="pledging.consentRule" meta={meta} build={(fd) => ({ customerLots: s(fd, 'consent') })}>
      {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
      <Radios name="consent" options={['AGREEMENT_COVERS', 'SEPARATE_CONSENT', 'NEVER']} value={value?.customerLots} label={t('consent')} t={t as never} />
    </Shell>
  );
}

export function PledgeCapForm({ value, meta }: { value: { mode: string; percentBps?: number } | null; meta: SettingMeta }) {
  const t = useTranslations('funding.settings');
  const build = (fd: FormData) => (s(fd, 'cap') === 'PERCENT_OF_OWED' ? { mode: 'PERCENT_OF_OWED', percentBps: parsePercentToBps(s(fd, 'capPct')) } : { mode: s(fd, 'cap') });
  return (
    <Shell settingKey="pledging.capVsCustomerDues" meta={meta} build={build}>
      {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
      <Radios name="cap" options={['NEVER_MORE_THAN_OWED', 'PERCENT_OF_OWED', 'NO_CAP']} value={value?.mode} label={t('cap')} t={t as never} />
      <Field label={t('capPct')} htmlFor="pl-cap-pct"><Input id="pl-cap-pct" name="capPct" inputMode="decimal" defaultValue={value?.percentBps ? String(value.percentBps / 100) : ''} /></Field>
    </Shell>
  );
}

type PledgeLimits = { pledge: { ohMaxPaise: string; oneMdMaxPaise: string }; release: { ohMaxPaise: string; oneMdMaxPaise: string }; closingRelease: string; maxCustomersPerPledge: number };
export function PledgeApprovalLimitsForm({ value, meta }: { value: PledgeLimits | null; meta: SettingMeta }) {
  const t = useTranslations('funding.settings');
  const build = (fd: FormData) => ({
    pledge: { ohMaxPaise: paise(fd, 'plOh'), oneMdMaxPaise: paise(fd, 'plMd') }, release: { ohMaxPaise: paise(fd, 'rlOh'), oneMdMaxPaise: paise(fd, 'rlMd') },
    closingRelease: s(fd, 'closingRelease'), maxCustomersPerPledge: Number(s(fd, 'maxCustomers')),
  });
  const v = (p: string | undefined) => (p ? rupees(p) : '');
  return (
    <Shell settingKey="pledging.approvalLimits" meta={meta} build={build}>
      {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('pledgeOhMax')} htmlFor="pl-oh"><Input id="pl-oh" name="plOh" inputMode="decimal" required defaultValue={v(value?.pledge.ohMaxPaise)} /></Field>
        <Field label={t('pledgeOneMdMax')} htmlFor="pl-md"><Input id="pl-md" name="plMd" inputMode="decimal" required defaultValue={v(value?.pledge.oneMdMaxPaise)} /></Field>
        <Field label={t('releaseOhMax')} htmlFor="rl-oh"><Input id="rl-oh" name="rlOh" inputMode="decimal" required defaultValue={v(value?.release.ohMaxPaise)} /></Field>
        <Field label={t('releaseOneMdMax')} htmlFor="rl-md"><Input id="rl-md" name="rlMd" inputMode="decimal" required defaultValue={v(value?.release.oneMdMaxPaise)} /></Field>
        <Field label={t('maxCustomers')} htmlFor="pl-maxc"><Input id="pl-maxc" name="maxCustomers" type="number" min={1} max={100} required defaultValue={value?.maxCustomersPerPledge ?? ''} /></Field>
      </div>
      <Radios name="closingRelease" options={['CLOSING_APPROVAL_IS_ENOUGH', 'OWN_APPROVAL']} value={value?.closingRelease} label={t('closingRelease')} t={t as never} />
    </Shell>
  );
}

export function PledgeCarriersForm({ value, meta }: { value: { mode: string; backInLockerBy: string } | null; meta: SettingMeta }) {
  const t = useTranslations('funding.settings');
  return (
    <Shell settingKey="pledging.carriers" meta={meta} build={(fd) => ({ mode: s(fd, 'carriers'), backInLockerBy: s(fd, 'backBy') })}>
      {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
      <Radios name="carriers" options={['RUNNER_ALONE', 'RUNNER_PLUS_MEMBER', 'TWO_STAFF']} value={value?.mode} label={t('carriers')} t={t as never} />
      <Field label={t('backBy')} htmlFor="pl-back"><Input id="pl-back" name="backBy" type="time" required defaultValue={value?.backInLockerBy ?? ''} /></Field>
    </Shell>
  );
}

export function PledgeMoneyRouteForm({ value, meta }: { value: { into: string } | null; meta: SettingMeta }) {
  const t = useTranslations('funding.settings');
  return (
    <Shell settingKey="pledging.moneyRoute" meta={meta} build={(fd) => ({ into: s(fd, 'moneyRoute') })}>
      {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
      <Radios name="moneyRoute" options={['MEMBER_THEN_MMGC_SAME_DAY', 'MMGC_BANK', 'CASH']} value={value?.into} label={t('moneyRoute')} t={t as never} />
    </Shell>
  );
}

export function PledgeAccountingForm({ value, meta }: { value: { borrowedAs: string } | null; meta: SettingMeta }) {
  const t = useTranslations('funding.settings');
  return (
    <Shell settingKey="pledging.accounting" meta={meta} build={(fd) => ({ borrowedAs: s(fd, 'accounting') })}>
      {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
      <Radios name="accounting" options={['LOAN_FROM_MEMBER', 'LOAN_FROM_INSTITUTION']} value={value?.borrowedAs} label={t('accounting')} t={t as never} />
    </Shell>
  );
}

export function PledgeClosingReturnForm({ value, meta }: { value: { workingDays: number; customerPaysFirst: string; earlyReleaseChargeBorneBy: string } | null; meta: SettingMeta }) {
  const t = useTranslations('funding.settings');
  const build = (fd: FormData) => ({ workingDays: Number(s(fd, 'returnDays')), customerPaysFirst: s(fd, 'paysFirst'), earlyReleaseChargeBorneBy: s(fd, 'earlyCharge') });
  return (
    <Shell settingKey="pledging.closingReturn" meta={meta} build={build}>
      {value === null && <p className="text-xs text-muted">{t('notSet')}</p>}
      <Field label={t('returnDays')} htmlFor="pl-days"><Input id="pl-days" name="returnDays" type="number" min={0} max={30} required defaultValue={value?.workingDays ?? ''} /></Field>
      <Radios name="paysFirst" options={['ALWAYS', 'SELECTED']} value={value?.customerPaysFirst} label={t('paysFirst')} t={t as never} />
      <Radios name="earlyCharge" options={['MMGC', 'CUSTOMER']} value={value?.earlyReleaseChargeBorneBy} label={t('earlyCharge')} t={t as never} />
    </Shell>
  );
}

/** Stage 7 · B2: pledge due-date reminders and the margin-call deadline (internal defaults — DV 7.125, 7.127, 7.135). */
export function PledgeRemindersForm({ value, meta }: { value: { bankerDays: number; ohDays: number; mdDays: number; planDays: number; marginCallDays: number } | null; meta: SettingMeta }) {
  const t = useTranslations('funding.settings');
  const keys = ['bankerDays', 'ohDays', 'mdDays', 'planDays', 'marginCallDays'] as const;
  const build = (fd: FormData) => Object.fromEntries(keys.map((k) => [k, Number(s(fd, k))]));
  return (
    <Shell settingKey="pledging.reminders" meta={meta} build={build}>
      <div className="grid gap-4 sm:grid-cols-2">
        {keys.map((k) => (
          <Field key={k} label={t(k)} htmlFor={`pr-${k}`}><Input id={`pr-${k}`} name={k} type="number" min={1} max={90} required defaultValue={value?.[k] ?? ''} /></Field>
        ))}
      </div>
    </Shell>
  );
}

/** Stage 7 · B2d: the IPM member statement (DV 7.037 / 7.039) and the AI receipt read (internal defaults). */
export function PledgeOperationsForm({ value, meta }: { value: { memberStatement: string; aiReadReceipts: boolean } | null; meta: SettingMeta }) {
  const t = useTranslations('funding.settings');
  const build = (fd: FormData) => ({ memberStatement: s(fd, 'memberStatement'), aiReadReceipts: s(fd, 'aiReadReceipts') === 'true' });
  return (
    <Shell settingKey="pledging.operations" meta={meta} build={build}>
      <Radios name="memberStatement" options={['MONTHLY', 'QUARTERLY', 'OFF']} value={value?.memberStatement} label={t('memberStatement')} t={t as never} />
      <Radios name="aiReadReceipts" options={['false', 'true']} value={value === null ? undefined : String(value.aiReadReceipts)} label={t('aiReadReceipts')} t={t as never} />
    </Shell>
  );
}

/** Stage 7 · C: the pledge optimiser (DigitalVetri defaults DV 7.055, 7.088–7.092, 7.161, 7.162; the bank reserve is MMGC's). */
export function OptimiserRulesForm({ value, meta }: { value: { bufferBps: number; unknownValuationBps: number; closingSoonDays: number; plansShown: number; minMonthlySavingPaise: string; suggestMoves: boolean; keepInBankPaise: string | null } | null; meta: SettingMeta }) {
  const t = useTranslations('funding.settings');
  const toPaise = (v: string) => { const [r, p = ''] = v.trim().split('.'); return (BigInt(r || '0') * 100n + BigInt((p + '00').slice(0, 2))).toString(); };
  const fromPaise = (v: string) => `${BigInt(v) / 100n}`;
  const build = (fd: FormData) => ({
    bufferBps: Math.round(Number(s(fd, 'buffer')) * 100), unknownValuationBps: Math.round(Number(s(fd, 'unknown')) * 100), closingSoonDays: Number(s(fd, 'soon')),
    plansShown: Number(s(fd, 'plans')), minMonthlySavingPaise: toPaise(s(fd, 'minSaving')), suggestMoves: s(fd, 'suggestMoves') === 'true',
    keepInBankPaise: s(fd, 'keep').trim() === '' ? null : toPaise(s(fd, 'keep')),
  });
  return (
    <Shell settingKey="optimiser.rules" meta={meta} build={build}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('optBuffer')} htmlFor="or-buffer"><Input id="or-buffer" name="buffer" inputMode="decimal" required defaultValue={value ? String(value.bufferBps / 100) : ''} /></Field>
        <Field label={t('optUnknown')} htmlFor="or-unknown"><Input id="or-unknown" name="unknown" inputMode="decimal" required defaultValue={value ? String(value.unknownValuationBps / 100) : ''} /></Field>
        <Field label={t('optSoon')} htmlFor="or-soon"><Input id="or-soon" name="soon" type="number" min={0} max={365} required defaultValue={value?.closingSoonDays ?? ''} /></Field>
        <Field label={t('optPlans')} htmlFor="or-plans"><Input id="or-plans" name="plans" type="number" min={1} max={5} required defaultValue={value?.plansShown ?? ''} /></Field>
        <Field label={t('optMinSaving')} htmlFor="or-min"><Input id="or-min" name="minSaving" inputMode="decimal" required defaultValue={value ? fromPaise(value.minMonthlySavingPaise) : ''} /></Field>
        <Field label={t('optKeep')} htmlFor="or-keep" hint={t('optKeepHint')}><Input id="or-keep" name="keep" inputMode="decimal" defaultValue={value?.keepInBankPaise ? fromPaise(value.keepInBankPaise) : ''} /></Field>
      </div>
      <Radios name="suggestMoves" options={['true', 'false']} value={value === null ? undefined : String(value.suggestMoves)} label={t('suggestMoves')} t={t as never} />
    </Shell>
  );
}

// ---------------------------------------------------------------- Stage 7 · D: investors (every MMGC choice unset until an MD saves it)

/** A radio group whose options read `investors.settings.<name>_<option>`; nothing is pre-selected while the setting is unset. */
function IvRadios({ name, options, value, label }: { name: string; options: readonly string[]; value: string | undefined; label: string }) {
  const t = useTranslations('investors.settings');
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm font-medium">{label}</legend>
      {options.map((o) => (
        <label key={o} className="flex min-h-11 items-center gap-2 text-sm">
          <input type="radio" name={name} value={o} required defaultChecked={value === o} /> {t(`${name}_${o}`)}
        </label>
      ))}
    </fieldset>
  );
}
function IvChecks({ name, options, value, label }: { name: string; options: readonly string[]; value: readonly string[] | undefined; label: string }) {
  const t = useTranslations('investors.settings');
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm font-medium">{label}</legend>
      {options.map((o) => <label key={o} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name={name} value={o} defaultChecked={value?.includes(o)} /> {t(`${name}_${o}`)}</label>)}
    </fieldset>
  );
}
const ivPct = (fd: FormData, k: string) => (s(fd, k).trim() === '' ? null : parsePercentToBps(s(fd, k)));
const ivPctReq = (fd: FormData, k: string) => parsePercentToBps(s(fd, k));
const ivMoney = (fd: FormData, k: string) => (s(fd, k).trim() === '' ? null : paise(fd, k));
const ivPctText = (b: number | null | undefined) => (b === null || b === undefined ? '' : formatBps(b));
const ivRupees = (p: string | null | undefined) => (p ? rupees(p) : '');
const ivNotSet = (v: unknown, t: (k: string) => string) => (v === null ? <p className="text-xs text-muted">{t('notSet')}</p> : null);

export function InvestorsEligibilityForm({ value, meta }: { value: { relations: string[]; forms: string[] } | null; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  const build = (fd: FormData) => ({ relations: fd.getAll('relation').map(String), forms: fd.getAll('form').map(String) });
  return (
    <Shell settingKey="investors.eligibility" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('eligibility')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('eligibilityHint')}</p>
      <IvChecks name="relation" options={['MD_PARTNER_DIRECTOR', 'RELATIVE', 'MEMBER_SHAREHOLDER', 'OTHER_PERSON']} value={value?.relations} label={t('relations')} />
      <IvChecks name="form" options={['INDIVIDUAL', 'HUF', 'FIRM', 'COMPANY', 'TRUST', 'NON_RESIDENT']} value={value?.forms} label={t('forms')} />
    </Shell>
  );
}

type IvTerms = { method: string; leapYear366: boolean; interestFrom: string; frequencies: string[]; compounding: string; payoutDay: string; fixedDay: number | null; firstPeriod: string; lastPeriod: string; rounding: string; tenureMonths: number[]; minAmountPaise: string; maxAmountPaise: string | null; lockInMonths: number };
export function InvestmentTermsForm({ value, meta }: { value: IvTerms | null; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  const build = (fd: FormData) => ({
    method: s(fd, 'method'), leapYear366: s(fd, 'leap') === 'true', interestFrom: s(fd, 'interestFrom'), frequencies: fd.getAll('frequency').map(String), compounding: s(fd, 'compounding'),
    payoutDay: s(fd, 'payoutDay'), fixedDay: s(fd, 'fixedDay').trim() === '' ? null : Number(s(fd, 'fixedDay')), firstPeriod: s(fd, 'firstPeriod'), lastPeriod: s(fd, 'lastPeriod'),
    rounding: s(fd, 'rounding'), tenureMonths: s(fd, 'tenures').split(/[,\s]+/).filter(Boolean).map(Number), minAmountPaise: paise(fd, 'min'), maxAmountPaise: ivMoney(fd, 'max'),
    lockInMonths: Number(s(fd, 'lockIn') || '0'),
  });
  return (
    <Shell settingKey="investments.terms" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('terms')}</h3>{ivNotSet(value, t)}
      <div className="grid gap-4 sm:grid-cols-2">
        <IvRadios name="method" options={['MONTHLY_FLAT', 'DAILY_365']} value={value?.method} label={t('methodLabel')} />
        <IvRadios name="leap" options={['true', 'false']} value={value === null ? undefined : String(value.leapYear366)} label={t('leapLabel')} />
        <IvRadios name="interestFrom" options={['MONEY_DAY', 'NEXT_DAY', 'RECEIPT_DATE']} value={value?.interestFrom} label={t('interestFromLabel')} />
        <IvChecks name="frequency" options={['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'AT_MATURITY']} value={value?.frequencies} label={t('frequenciesLabel')} />
        <IvRadios name="compounding" options={['NONE', 'MONTHLY', 'QUARTERLY', 'YEARLY']} value={value?.compounding} label={t('compoundingLabel')} />
        <IvRadios name="payoutDay" options={['OWN_DATE', 'FIXED']} value={value?.payoutDay} label={t('payoutDayLabel')} />
        <IvRadios name="firstPeriod" options={['PRO_RATA', 'FROM_NEXT_PERIOD']} value={value?.firstPeriod} label={t('firstPeriodLabel')} />
        <IvRadios name="lastPeriod" options={['PRO_RATA', 'COMPLETED_ONLY']} value={value?.lastPeriod} label={t('lastPeriodLabel')} />
        <IvRadios name="rounding" options={['NEAREST_RUPEE', 'DOWN_RUPEE', 'PAISA']} value={value?.rounding} label={t('roundingLabel')} />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('fixedDay')} htmlFor="it-fd" hint={t('fixedDayHint')}><Input id="it-fd" name="fixedDay" type="number" min={1} max={28} defaultValue={value?.fixedDay ?? ''} /></Field>
        <Field label={t('tenures')} htmlFor="it-ten" hint={t('tenuresHint')}><Input id="it-ten" name="tenures" required defaultValue={value?.tenureMonths.join(', ') ?? ''} /></Field>
        <Field label={t('lockIn')} htmlFor="it-li"><Input id="it-li" name="lockIn" type="number" min={0} max={240} required defaultValue={value?.lockInMonths ?? ''} /></Field>
        <Field label={t('minAmount')} htmlFor="it-min"><Input id="it-min" name="min" inputMode="decimal" required defaultValue={ivRupees(value?.minAmountPaise)} /></Field>
        <Field label={t('maxAmount')} htmlFor="it-max" hint={t('optional')}><Input id="it-max" name="max" inputMode="decimal" defaultValue={ivRupees(value?.maxAmountPaise)} /></Field>
      </div>
    </Shell>
  );
}

export function InvestmentRatesForm({ value, meta }: { value: { mode: string; card: { minAmountPaise: string; minMonths: number; rateBpsPerYear: number }[]; seniorExtraBps: number | null } | null; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  const build = (fd: FormData) => ({
    mode: s(fd, 'rateMode'), seniorExtraBps: ivPct(fd, 'senior'),
    card: s(fd, 'card').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [amt, months, rate] = l.split(',').map((x) => x.trim());
      return { minAmountPaise: parseRupees(amt ?? '').toString(), minMonths: Number(months), rateBpsPerYear: parsePercentToBps(rate ?? '') };
    }),
  });
  return (
    <Shell settingKey="investments.rates" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('rates')}</h3>{ivNotSet(value, t)}
      <IvRadios name="rateMode" options={['NEGOTIATED', 'CARD', 'CARD_DEFAULT']} value={value?.mode} label={t('rateModeLabel')} />
      <Field label={t('card')} htmlFor="ir-card" hint={t('cardHint')}><Textarea id="ir-card" name="card" rows={4} defaultValue={value?.card.map((r) => `${rupees(r.minAmountPaise)}, ${r.minMonths}, ${formatBps(r.rateBpsPerYear)}`).join('\n') ?? ''} /></Field>
      <Field label={t('senior')} htmlFor="ir-sen" hint={t('optional')}><Input id="ir-sen" name="senior" inputMode="decimal" defaultValue={ivPctText(value?.seniorExtraBps)} /></Field>
    </Shell>
  );
}

export function InvestmentApprovalForm({ value, meta }: { value: { mdApproval: string; abovePaise: string | null } | null; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  return (
    <Shell settingKey="investments.approvalLimits" meta={meta} build={(fd) => ({ mdApproval: s(fd, 'mdApproval'), abovePaise: ivMoney(fd, 'above') })}>
      <h3 className="text-sm font-semibold">{t('approval')}</h3>{ivNotSet(value, t)}
      <IvRadios name="mdApproval" options={['NO', 'ABOVE', 'ALWAYS']} value={value?.mdApproval} label={t('mdApprovalLabel')} />
      <Field label={t('above')} htmlFor="ia-above"><Input id="ia-above" name="above" inputMode="decimal" defaultValue={ivRupees(value?.abovePaise)} /></Field>
    </Shell>
  );
}

export function InvestmentPayoutApprovalForm({ value, meta }: { value: { mode: string; abovePaise: string | null } | null; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  return (
    <Shell settingKey="investments.payoutApproval" meta={meta} build={(fd) => ({ mode: s(fd, 'payoutApproval'), abovePaise: ivMoney(fd, 'pabove') })}>
      <h3 className="text-sm font-semibold">{t('payoutApproval')}</h3>{ivNotSet(value, t)}
      <IvRadios name="payoutApproval" options={['ACCOUNTS', 'MD_ABOVE', 'MD_RUN']} value={value?.mode} label={t('payoutApprovalLabel')} />
      <Field label={t('above')} htmlFor="ipa-above"><Input id="ipa-above" name="pabove" inputMode="decimal" defaultValue={ivRupees(value?.abovePaise)} /></Field>
    </Shell>
  );
}

export function FundingCashForm({ value, meta }: { value: { investorMoneyIn: string; investorPayouts: string } | null; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  return (
    <Shell settingKey="funding.cashAllowed" meta={meta} build={(fd) => ({ investorMoneyIn: s(fd, 'cashIn'), investorPayouts: s(fd, 'cashOut') })}>
      <h3 className="text-sm font-semibold">{t('cash')}</h3>{ivNotSet(value, t)}
      <IvRadios name="cashIn" options={['BANK_ONLY', 'CASH_BELOW_LIMIT']} value={value?.investorMoneyIn} label={t('cashInLabel')} />
      <IvRadios name="cashOut" options={['BANK_ONLY', 'CASH_BELOW_LIMIT']} value={value?.investorPayouts} label={t('cashOutLabel')} />
    </Shell>
  );
}

export function InvestmentSignerForm({ value, meta }: { value: { signer: string; authorisedName: string | null } | null; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  return (
    <Shell settingKey="investments.signer" meta={meta} build={(fd) => ({ signer: s(fd, 'signer'), authorisedName: s(fd, 'signerName').trim() || null })}>
      <h3 className="text-sm font-semibold">{t('signer')}</h3>{ivNotSet(value, t)}
      <IvRadios name="signer" options={['ANY_MD', 'BOTH_MDS', 'AUTHORISED']} value={value?.signer} label={t('signerLabel')} />
      <Field label={t('signerName')} htmlFor="is-name"><Input id="is-name" name="signerName" maxLength={120} defaultValue={value?.authorisedName ?? ''} /></Field>
    </Shell>
  );
}

type IvWithdrawal = { early: string; reducedRateBps: number | null; chargeBps: number | null; noticeDays: number; part: { minPaise: string; mustStayPaise: string } | null; approval: string; bothAbovePaise: string | null };
export function InvestmentWithdrawalForm({ value, meta }: { value: IvWithdrawal | null; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  const build = (fd: FormData) => ({
    early: s(fd, 'early'), reducedRateBps: ivPct(fd, 'reduced'), chargeBps: ivPct(fd, 'charge'), noticeDays: Number(s(fd, 'notice') || '0'),
    part: s(fd, 'part') === 'true' ? { minPaise: paise(fd, 'partMin'), mustStayPaise: paise(fd, 'partStay') } : null,
    approval: s(fd, 'wApproval'), bothAbovePaise: ivMoney(fd, 'bothAbove'),
  });
  return (
    <Shell settingKey="investments.withdrawal" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('withdrawal')}</h3>{ivNotSet(value, t)}
      <div className="grid gap-4 sm:grid-cols-2">
        <IvRadios name="early" options={['NOT_ALLOWED', 'REDUCED_RATE', 'CHARGE']} value={value?.early} label={t('earlyLabel')} />
        <IvRadios name="part" options={['true', 'false']} value={value === null ? undefined : String(value.part !== null)} label={t('partLabel')} />
        <IvRadios name="wApproval" options={['ONE_MD', 'BOTH_ABOVE']} value={value?.approval} label={t('wApprovalLabel')} />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('reduced')} htmlFor="iw-r"><Input id="iw-r" name="reduced" inputMode="decimal" defaultValue={ivPctText(value?.reducedRateBps)} /></Field>
        <Field label={t('charge')} htmlFor="iw-c"><Input id="iw-c" name="charge" inputMode="decimal" defaultValue={ivPctText(value?.chargeBps)} /></Field>
        <Field label={t('notice')} htmlFor="iw-n"><Input id="iw-n" name="notice" type="number" min={0} max={365} required defaultValue={value?.noticeDays ?? ''} /></Field>
        <Field label={t('partMin')} htmlFor="iw-pm"><Input id="iw-pm" name="partMin" inputMode="decimal" defaultValue={ivRupees(value?.part?.minPaise)} /></Field>
        <Field label={t('partStay')} htmlFor="iw-ps"><Input id="iw-ps" name="partStay" inputMode="decimal" defaultValue={value?.part ? rupees(value.part.mustStayPaise) : ''} /></Field>
        <Field label={t('bothAbove')} htmlFor="iw-ba"><Input id="iw-ba" name="bothAbove" inputMode="decimal" defaultValue={ivRupees(value?.bothAbovePaise)} /></Field>
      </div>
    </Shell>
  );
}

export function InvestmentMaturityForm({ value, meta }: { value: { noInstruction: string; afterMaturity: string; afterMaturityRateBps: number | null; frequencyChange: boolean } | null; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  const build = (fd: FormData) => ({ noInstruction: s(fd, 'noInstruction'), afterMaturity: s(fd, 'afterMaturity'), afterMaturityRateBps: ivPct(fd, 'afterRate'), frequencyChange: s(fd, 'freqChange') === 'true' });
  return (
    <Shell settingKey="investments.maturity" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('maturity')}</h3>{ivNotSet(value, t)}
      <div className="grid gap-4 sm:grid-cols-3">
        <IvRadios name="noInstruction" options={['REPAY', 'RENEW', 'HOLD']} value={value?.noInstruction} label={t('noInstructionLabel')} />
        <IvRadios name="afterMaturity" options={['STOPS', 'SAME_RATE', 'OTHER_RATE']} value={value?.afterMaturity} label={t('afterMaturityLabel')} />
        <IvRadios name="freqChange" options={['true', 'false']} value={value === null ? undefined : String(value.frequencyChange)} label={t('freqChangeLabel')} />
      </div>
      <Field label={t('afterRate')} htmlFor="im-ar"><Input id="im-ar" name="afterRate" inputMode="decimal" defaultValue={ivPctText(value?.afterMaturityRateBps)} /></Field>
    </Shell>
  );
}

export function InvestmentOnDeathForm({ value, meta }: { value: { interest: string; documents: string } | null; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  return (
    <Shell settingKey="investments.onDeath" meta={meta} build={(fd) => ({ interest: s(fd, 'deathInterest'), documents: s(fd, 'deathDocs') })}>
      <h3 className="text-sm font-semibold">{t('onDeath')}</h3>{ivNotSet(value, t)}
      <IvRadios name="deathInterest" options={['RUNS_UNTIL_SETTLED', 'STOPS_ON_DEATH']} value={value?.interest} label={t('deathInterestLabel')} />
      <Field label={t('deathDocs')} htmlFor="id-docs"><Textarea id="id-docs" name="deathDocs" rows={2} required maxLength={500} defaultValue={value?.documents ?? ''} /></Field>
    </Shell>
  );
}

export function OpeningInterestFromForm({ value, meta }: { value: string | null; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  return (
    <Shell settingKey="investments.openingInterestFrom" meta={meta} build={(fd) => s(fd, 'openingFrom')}>
      <h3 className="text-sm font-semibold">{t('openingFrom')}</h3>{ivNotSet(value, t)}
      <IvRadios name="openingFrom" options={['PAID_UP_TO', 'START_DATE']} value={value ?? undefined} label={t('openingFromLabel')} />
    </Shell>
  );
}

export function LoanAgainstForm({ value, meta }: { value: { allowed: boolean; maxBps: number | null } | null; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  return (
    <Shell settingKey="investments.loanAgainst" meta={meta} build={(fd) => ({ allowed: s(fd, 'loanAgainst') === 'true', maxBps: ivPct(fd, 'loanMax') })}>
      <h3 className="text-sm font-semibold">{t('loanAgainst')}</h3>{ivNotSet(value, t)}
      <IvRadios name="loanAgainst" options={['false', 'true']} value={value === null ? undefined : String(value.allowed)} label={t('loanAgainstLabel')} />
      <Field label={t('loanMax')} htmlFor="il-max"><Input id="il-max" name="loanMax" inputMode="decimal" defaultValue={ivPctText(value?.maxBps)} /></Field>
    </Shell>
  );
}

type IvTds = { mode: string; section: string; rateBps: number; formRates: Partial<Record<string, number>>; thresholdPaise: string; seniorThresholdPaise: string | null; countPer: string; onCrossing: string; noPan: string; noPanRateBps: number | null; inoperativePan: string; form15WarnAbovePaise: string | null; rounding: string };
const IV_FORMS = ['INDIVIDUAL', 'HUF', 'FIRM', 'COMPANY', 'TRUST', 'NON_RESIDENT'] as const;
export function TdsInvestorForm({ value, meta }: { value: IvTds | null; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  const build = (fd: FormData) => ({
    mode: s(fd, 'tdsMode'), section: s(fd, 'section').trim(), rateBps: ivPctReq(fd, 'tdsRate'),
    formRates: Object.fromEntries(IV_FORMS.flatMap((f) => (s(fd, `fr_${f}`).trim() === '' ? [] : [[f, parsePercentToBps(s(fd, `fr_${f}`))]]))),
    thresholdPaise: paise(fd, 'threshold'), seniorThresholdPaise: ivMoney(fd, 'seniorThreshold'), countPer: s(fd, 'countPer'), onCrossing: s(fd, 'onCrossing'),
    noPan: s(fd, 'noPan'), noPanRateBps: ivPct(fd, 'noPanRate'), inoperativePan: s(fd, 'inoperativePan'), form15WarnAbovePaise: ivMoney(fd, 'form15Warn'), rounding: s(fd, 'tdsRounding'),
  });
  return (
    <Shell settingKey="tds.investor" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('tds')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('tdsHint')}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <IvRadios name="tdsMode" options={['PER_INVESTOR', 'FIXED', 'PER_FORM']} value={value?.mode} label={t('tdsModeLabel')} />
        <IvRadios name="countPer" options={['INVESTOR', 'INVESTMENT']} value={value?.countPer} label={t('countPerLabel')} />
        <IvRadios name="onCrossing" options={['WHOLE_YEAR', 'FROM_CROSSING']} value={value?.onCrossing} label={t('onCrossingLabel')} />
        <IvRadios name="noPan" options={['BLOCK', 'HIGHER_RATE']} value={value?.noPan} label={t('noPanLabel')} />
        <IvRadios name="inoperativePan" options={['AS_NO_PAN', 'HOLD']} value={value?.inoperativePan} label={t('inoperativePanLabel')} />
        <IvRadios name="tdsRounding" options={['NEAREST_RUPEE', 'PAISA']} value={value?.rounding} label={t('tdsRoundingLabel')} />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('section')} htmlFor="tx-sec"><Input id="tx-sec" name="section" required maxLength={20} defaultValue={value?.section ?? ''} /></Field>
        <Field label={t('tdsRate')} htmlFor="tx-rate"><Input id="tx-rate" name="tdsRate" inputMode="decimal" required defaultValue={ivPctText(value?.rateBps)} /></Field>
        <Field label={t('noPanRate')} htmlFor="tx-np"><Input id="tx-np" name="noPanRate" inputMode="decimal" defaultValue={ivPctText(value?.noPanRateBps)} /></Field>
        <Field label={t('threshold')} htmlFor="tx-th"><Input id="tx-th" name="threshold" inputMode="decimal" required defaultValue={value ? rupees(value.thresholdPaise) : ''} /></Field>
        <Field label={t('seniorThreshold')} htmlFor="tx-sth" hint={t('optional')}><Input id="tx-sth" name="seniorThreshold" inputMode="decimal" defaultValue={ivRupees(value?.seniorThresholdPaise)} /></Field>
        <Field label={t('form15Warn')} htmlFor="tx-15" hint={t('optional')}><Input id="tx-15" name="form15Warn" inputMode="decimal" defaultValue={ivRupees(value?.form15WarnAbovePaise)} /></Field>
      </div>
      <fieldset className="grid gap-4 sm:grid-cols-3">
        <legend className="text-sm font-medium">{t('formRates')}</legend>
        {IV_FORMS.map((f) => <Field key={f} label={t(`form_${f}`)} htmlFor={`tx-f-${f}`}><Input id={`tx-f-${f}`} name={`fr_${f}`} inputMode="decimal" defaultValue={ivPctText(value?.formRates[f])} /></Field>)}
      </fieldset>
    </Shell>
  );
}

export function InvestmentNoticesForm({ value, meta }: { value: { holiday: string; maturityFlagDays: number[]; askInvestorDays: number; statement: string; email: boolean; yearlySummary: boolean }; meta: SettingMeta }) {
  const t = useTranslations('investors.settings');
  const build = (fd: FormData) => ({
    holiday: s(fd, 'holiday'), maturityFlagDays: s(fd, 'flags').split(/[,\s]+/).filter(Boolean).map(Number), askInvestorDays: Number(s(fd, 'ask')),
    statement: s(fd, 'statement'), email: s(fd, 'email') === 'true', yearlySummary: s(fd, 'yearly') === 'true',
  });
  return (
    <Shell settingKey="investments.notices" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('notices')}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <IvRadios name="holiday" options={['PREVIOUS', 'NEXT']} value={value.holiday} label={t('holidayLabel')} />
        <IvRadios name="statement" options={['QUARTERLY', 'MONTHLY', 'ON_REQUEST']} value={value.statement} label={t('statementLabel')} />
        <IvRadios name="email" options={['true', 'false']} value={String(value.email)} label={t('emailLabel')} />
        <IvRadios name="yearly" options={['true', 'false']} value={String(value.yearlySummary)} label={t('yearlyLabel')} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('flags')} htmlFor="in-fl" hint={t('flagsHint')}><Input id="in-fl" name="flags" required defaultValue={value.maturityFlagDays.join(', ')} /></Field>
        <Field label={t('ask')} htmlFor="in-ask"><Input id="in-ask" name="ask" type="number" min={1} max={365} required defaultValue={value.askInvestorDays} /></Field>
      </div>
    </Shell>
  );
}

// Stage 7 · E: treasury — money kept aside, which approvals the funding check covers, own capital and its cost.
export function FundingReservesForm({ value, meta }: { value: { bankMinPaise: string; cashPerBranchMinPaise: string } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.treasury');
  return (
    <Shell settingKey="funding.reserves" meta={meta} build={(fd) => ({ bankMinPaise: paise(fd, 'bankMin'), cashPerBranchMinPaise: paise(fd, 'cashMin') })}>
      <h3 className="text-sm font-semibold">{t('reserves')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('reservesHint')}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('bankMin')} htmlFor="fr-b"><Input id="fr-b" name="bankMin" inputMode="decimal" defaultValue={value ? rupees(value.bankMinPaise) : ''} required /></Field>
        <Field label={t('cashMin')} htmlFor="fr-c"><Input id="fr-c" name="cashMin" inputMode="decimal" defaultValue={value ? rupees(value.cashPerBranchMinPaise) : ''} required /></Field>
      </div>
    </Shell>
  );
}

export function FundingCheckScopeForm({ value, meta, types }: { value: { types: string[]; minPaise: string } | null; meta: SettingMeta; types: { code: string; label: string }[] }) {
  const t = useTranslations('settings.treasury');
  return (
    <Shell settingKey="funding.checkScope" meta={meta} build={(fd) => ({ types: fd.getAll('scopeType').map(String), minPaise: paise(fd, 'scopeMin') })}>
      <h3 className="text-sm font-semibold">{t('scope')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('scopeHint')}</p>
      <fieldset className="flex flex-wrap gap-4 text-sm">
        {types.map((x) => <label key={x.code} className="flex min-h-11 items-center gap-2"><input type="checkbox" name="scopeType" value={x.code} defaultChecked={value?.types.includes(x.code)} />{x.label}</label>)}
      </fieldset>
      <Field label={t('scopeMin')} htmlFor="fs-m"><Input id="fs-m" name="scopeMin" inputMode="decimal" defaultValue={value ? rupees(value.minPaise) : ''} required /></Field>
    </Shell>
  );
}

export function FundingOwnCapitalForm({ value, meta }: { value: { amountPaise: string; costBpsPerYear: number | null } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.treasury');
  return (
    <Shell settingKey="funding.ownCapital" meta={meta} build={(fd) => ({ amountPaise: paise(fd, 'ownAmt'), costBpsPerYear: s(fd, 'ownCost').trim() === '' ? null : Math.round(Number(s(fd, 'ownCost')) * 100) })}>
      <h3 className="text-sm font-semibold">{t('own')}</h3>{ivNotSet(value, t)}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('ownAmount')} htmlFor="fo-a"><Input id="fo-a" name="ownAmt" inputMode="decimal" defaultValue={value ? rupees(value.amountPaise) : ''} required /></Field>
        <Field label={t('ownCost')} htmlFor="fo-c" hint={t('ownCostHint')}><Input id="fo-c" name="ownCost" inputMode="decimal" defaultValue={value?.costBpsPerYear != null ? (value.costBpsPerYear / 100).toString() : ''} /></Field>
      </div>
    </Shell>
  );
}

// Stage 7 · F: profit — staff cost per loan (by loan type; blank = not set) and the expected-loss table per risk band.
export function ProfitStaffCostForm({ value, meta }: { value: { method: 'FLAT_PER_LOAN'; perLoanPaise: Record<string, string | null> } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.profit');
  return (
    <Shell settingKey="profit.staffCost" meta={meta} build={(fd) => ({
      method: 'FLAT_PER_LOAN', perLoanPaise: Object.fromEntries(LOAN_TYPES.map((x) => [x, s(fd, `staff-${x}`).trim() === '' ? null : paise(fd, `staff-${x}`)])),
    })}>
      <h3 className="text-sm font-semibold">{t('staff')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('staffHint')}</p>
      <div className="grid gap-4 sm:grid-cols-4">
        {LOAN_TYPES.map((x) => (
          <Field key={x} label={t('perLoan', { type: x })} htmlFor={`ps-${x}`}><Input id={`ps-${x}`} name={`staff-${x}`} inputMode="decimal" defaultValue={value?.perLoanPaise[x] ? rupees(value.perLoanPaise[x]!) : ''} /></Field>
        ))}
      </div>
    </Shell>
  );
}

export function ProfitLossTableForm({ value, meta, bandLabels }: { value: { bpsByBand: number[] } | null; meta: SettingMeta; bandLabels: string[] }) {
  const t = useTranslations('settings.profit');
  const [fill, setFill] = useState<{ n: number; bps: (number | null)[] }>({ n: 0, bps: bandLabels.map((_, i) => value?.bpsByBand[i] ?? null) });
  if (bandLabels.length < 3) return <div><h3 className="text-sm font-semibold">{t('loss')}</h3><p className="text-xs text-muted">{t('bandsFirst')}</p></div>;
  return (
    <Shell settingKey="profit.expectedLossTable" meta={meta} build={(fd) => ({ bpsByBand: bandLabels.map((_, i) => parsePercentToBps(s(fd, `loss-${i}`))) })}>
      <h3 className="text-sm font-semibold">{t('loss')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('lossHint')}</p>
      <div key={fill.n} className="grid gap-4 sm:grid-cols-5">
        {bandLabels.map((label, i) => (
          <Field key={label} label={t('lossBand', { band: label })} htmlFor={`pl-${i}`}><Input id={`pl-${i}`} name={`loss-${i}`} inputMode="decimal" required defaultValue={fill.bps[i] != null ? (fill.bps[i]! / 100).toString() : ''} /></Field>
        ))}
      </div>
      <Button type="button" variant="secondary" onClick={() => setFill((f) => ({ n: f.n + 1, bps: bandLabels.map((_, i) => PROFIT_SUGGESTED_LOSS_BPS[i] ?? null) }))}>{t('suggested')}</Button>
    </Shell>
  );
}

// Stage 8 · A: from which amount only the Accounts Head checks a payout.
export function PaymentsCheckerForm({ value, meta }: { value: { headChecksAbovePaise: string } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="payments.checkerThresholds" meta={meta} build={(fd) => ({ headChecksAbovePaise: paise(fd, 'headAbove') })}>
      <h3 className="text-sm font-semibold">{t('checker')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('checkerHint')}</p>
      <Field label={t('headAbove')} htmlFor="pd-h"><Input id="pd-h" name="headAbove" inputMode="decimal" required defaultValue={value ? rupees(value.headChecksAbovePaise) : ''} /></Field>
    </Shell>
  );
}

// Stage 8 · C: up to what amount a counted cash difference may be signed with an explanation.
export function CashDifferencesForm({ value, meta }: { value: { acceptUpToPaise: string } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="cash.differences" meta={meta} build={(fd) => ({ acceptUpToPaise: paise(fd, 'acceptUpTo') })}>
      <h3 className="text-sm font-semibold">{t('cashDiff')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('cashDiffHint')}</p>
      <Field label={t('acceptUpTo')} htmlFor="cd-a"><Input id="cd-a" name="acceptUpTo" inputMode="decimal" required defaultValue={value ? rupees(value.acceptUpToPaise) : ''} /></Field>
    </Shell>
  );
}

// Stage 8 · D: who approves expenses by amount; above which amount a transfer, adjustment or journal also needs the OH.
export function ExpensesApprovalsForm({ value, meta }: { value: { accountsHeadUpToPaise: string; ohUpToPaise: string } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="expenses.approvals" meta={meta} build={(fd) => ({ accountsHeadUpToPaise: paise(fd, 'headUpTo'), ohUpToPaise: paise(fd, 'ohUpTo') })}>
      <h3 className="text-sm font-semibold">{t('expenses')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('expensesHint')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('headUpTo')} htmlFor="ea-h"><Input id="ea-h" name="headUpTo" inputMode="decimal" required defaultValue={value ? rupees(value.accountsHeadUpToPaise) : ''} /></Field>
        <Field label={t('ohUpTo')} htmlFor="ea-o"><Input id="ea-o" name="ohUpTo" inputMode="decimal" required defaultValue={value ? rupees(value.ohUpToPaise) : ''} /></Field>
      </div>
    </Shell>
  );
}

export function AdjustmentApprovalsForm({ value, meta }: { value: { ohAbovePaise: string } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="accounts.adjustmentApprovals" meta={meta} build={(fd) => ({ ohAbovePaise: paise(fd, 'ohAbove') })}>
      <h3 className="text-sm font-semibold">{t('journals')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('journalsHint')}</p>
      <Field label={t('ohAbove')} htmlFor="aa-o"><Input id="aa-o" name="ohAbove" inputMode="decimal" required defaultValue={value ? rupees(value.ohAbovePaise) : ''} /></Field>
    </Shell>
  );
}

// Stage 8 · E: the CA's TDS table for vendor payments (up to 6 sections; an empty row is ignored).
type TdsSec = { code: string; label: string; rateBps: number; noPanRateBps: number; singleBillAbovePaise: string | null; yearlyAbovePaise: string | null };
export function TdsPaymentsForm({ value, meta }: { value: { sections: TdsSec[] } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  const rows = [0, 1, 2, 3, 4, 5];
  const opt = (fd: FormData, k: string) => (s(fd, k).trim() ? paise(fd, k) : null);
  return (
    <Shell settingKey="tds.payments" meta={meta} build={(fd) => ({
      sections: rows.filter((i) => s(fd, `code${i}`).trim()).map((i) => ({
        code: s(fd, `code${i}`).trim().toUpperCase(), label: s(fd, `label${i}`).trim(), rateBps: parsePercentToBps(s(fd, `rate${i}`)), noPanRateBps: parsePercentToBps(s(fd, `nopan${i}`)),
        singleBillAbovePaise: opt(fd, `single${i}`), yearlyAbovePaise: opt(fd, `yearly${i}`),
      })),
    })}>
      <h3 className="text-sm font-semibold">{t('tds')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('tdsHint')}</p>
      {rows.map((i) => {
        const v = value?.sections[i];
        return (
          <div key={i} className="grid gap-2 sm:grid-cols-6">
            <Field label={t('tdsCode')} htmlFor={`td-c${i}`}><Input id={`td-c${i}`} name={`code${i}`} defaultValue={v?.code ?? ''} /></Field>
            <Field label={t('tdsLabel')} htmlFor={`td-l${i}`}><Input id={`td-l${i}`} name={`label${i}`} defaultValue={v?.label ?? ''} /></Field>
            <Field label={t('tdsRate')} htmlFor={`td-r${i}`}><Input id={`td-r${i}`} name={`rate${i}`} inputMode="decimal" defaultValue={v ? formatBps(v.rateBps) : ''} /></Field>
            <Field label={t('tdsNoPan')} htmlFor={`td-n${i}`}><Input id={`td-n${i}`} name={`nopan${i}`} inputMode="decimal" defaultValue={v ? formatBps(v.noPanRateBps) : ''} /></Field>
            <Field label={t('tdsSingle')} htmlFor={`td-s${i}`}><Input id={`td-s${i}`} name={`single${i}`} inputMode="decimal" defaultValue={v?.singleBillAbovePaise ? rupees(v.singleBillAbovePaise) : ''} /></Field>
            <Field label={t('tdsYearly')} htmlFor={`td-y${i}`}><Input id={`td-y${i}`} name={`yearly${i}`} inputMode="decimal" defaultValue={v?.yearlyAbovePaise ? rupees(v.yearlyAbovePaise) : ''} /></Field>
          </div>
        );
      })}
    </Shell>
  );
}

// Stage 8 · E: repeated cash just under the limit.
export function ComplianceFlagRulesForm({ value, meta }: { value: { structuring: { withinPct: number; windowDays: number; minCount: number } } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  const n = (fd: FormData, k: string) => Number(s(fd, k));
  return (
    <Shell settingKey="compliance.flagRules" meta={meta} build={(fd) => ({ structuring: { withinPct: n(fd, 'within'), windowDays: n(fd, 'days'), minCount: n(fd, 'count') } })}>
      <h3 className="text-sm font-semibold">{t('flags')}</h3>
      <p className="text-xs text-muted">{t('flagsHint')}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('flagsWithin')} htmlFor="cf-w"><Input id="cf-w" name="within" inputMode="numeric" required defaultValue={value?.structuring.withinPct ?? ''} /></Field>
        <Field label={t('flagsDays')} htmlFor="cf-d"><Input id="cf-d" name="days" inputMode="numeric" required defaultValue={value?.structuring.windowDays ?? ''} /></Field>
        <Field label={t('flagsCount')} htmlFor="cf-c"><Input id="cf-c" name="count" inputMode="numeric" required defaultValue={value?.structuring.minCount ?? ''} /></Field>
      </div>
    </Shell>
  );
}

// Stage 8 · F: how often each risk level's KYC is refreshed (months).
export function KycRefreshForm({ value, meta }: { value: { monthsByRisk: { LOW: number; MEDIUM: number; HIGH: number } } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  const n = (fd: FormData, k: string) => Number(s(fd, k));
  return (
    <Shell settingKey="kyc.refresh" meta={meta} build={(fd) => ({ monthsByRisk: { LOW: n(fd, 'low'), MEDIUM: n(fd, 'medium'), HIGH: n(fd, 'high') } })}>
      <h3 className="text-sm font-semibold">{t('rekyc')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('rekycHint')}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {(['low', 'medium', 'high'] as const).map((k) => (
          <Field key={k} label={t(`rekyc_${k}`)} htmlFor={`kr-${k}`}><Input id={`kr-${k}`} name={k} inputMode="numeric" required defaultValue={value ? value.monthsByRisk[k.toUpperCase() as 'LOW'] : ''} /></Field>
        ))}
      </div>
    </Shell>
  );
}

// Stage 8 · G: the Tally company the vouchers import into (as the CA gives it).
export function TallyExportForm({ value, meta }: { value: { companyName: string } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="tally.export" meta={meta} build={(fd) => ({ companyName: s(fd, 'companyName') })}>
      <h3 className="text-sm font-semibold">{t('tally')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('tallyHint')}</p>
      <Field label={t('tallyCompany')} htmlFor="tx-c"><Input id="tx-c" name="companyName" required maxLength={120} defaultValue={value?.companyName ?? ''} /></Field>
    </Shell>
  );
}

// Stage 9 · A: whether staff (and their relatives) may borrow (MMGC's rule), and HR's daily reveal limit.
export function StaffAsBorrowersForm({ value, meta }: { value: { mode: 'REFUSE' | 'OTHERS_HANDLE' | 'STAFF_TERMS' } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="staff.asBorrowers" meta={meta} build={(fd) => ({ mode: s(fd, 'mode') })}>
      <h3 className="text-sm font-semibold">{t('staffBorrow')}</h3>{ivNotSet(value, t)}
      <Field label={t('staffBorrowMode')} htmlFor="sb-m">
        <Select id="sb-m" name="mode" required defaultValue={value?.mode ?? ''}>
          <option value="" disabled>—</option>
          {(['REFUSE', 'OTHERS_HANDLE', 'STAFF_TERMS'] as const).map((m) => <option key={m} value={m}>{t(`staffBorrow_${m}`)}</option>)}
        </Select>
      </Field>
    </Shell>
  );
}

export function HrRevealLimitForm({ value, meta }: { value: { perDay: number } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="hr.revealLimit" meta={meta} build={(fd) => ({ perDay: Number(s(fd, 'perDay')) })}>
      <h3 className="text-sm font-semibold">{t('hrReveal')}</h3>
      <Field label={t('hrRevealPerDay')} htmlFor="hr-r"><Input id="hr-r" name="perDay" inputMode="numeric" required defaultValue={value?.perDay ?? 20} /></Field>
    </Shell>
  );
}

// Stage 9 · B: MMGC's working hours and weekly off days, and the late rules (grace minutes).
export function WorkingTimeForm({ value, meta }: { value: { shiftStart: string; shiftEnd: string; weeklyOff: number[] } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  const days = [0, 1, 2, 3, 4, 5, 6];
  return (
    <Shell settingKey="hr.workingTime" meta={meta} build={(fd) => ({ shiftStart: s(fd, 'start'), shiftEnd: s(fd, 'end'), weeklyOff: days.filter((d) => fd.get(`off${d}`) === 'on') })}>
      <h3 className="text-sm font-semibold">{t('workingTime')}</h3>{ivNotSet(value, t)}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('shiftStart')} htmlFor="wt-s"><Input id="wt-s" name="start" type="time" required defaultValue={value?.shiftStart ?? ''} /></Field>
        <Field label={t('shiftEnd')} htmlFor="wt-e"><Input id="wt-e" name="end" type="time" required defaultValue={value?.shiftEnd ?? ''} /></Field>
      </div>
      <fieldset className="flex flex-wrap gap-3 text-sm"><legend className="text-xs text-muted">{t('weeklyOff')}</legend>
        {days.map((d) => <label key={d} className="flex items-center gap-1"><input type="checkbox" name={`off${d}`} defaultChecked={value?.weeklyOff.includes(d) ?? false} />{t(`day${d}`)}</label>)}
      </fieldset>
    </Shell>
  );
}

export function LateRulesForm({ value, meta }: { value: { graceMinutes: number } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="hr.lateRules" meta={meta} build={(fd) => ({ graceMinutes: Number(s(fd, 'grace')) })}>
      <h3 className="text-sm font-semibold">{t('lateRules')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('lateRulesHint')}</p>
      <Field label={t('graceMinutes')} htmlFor="lr-g"><Input id="lr-g" name="grace" inputMode="numeric" required defaultValue={value?.graceMinutes ?? ''} /></Field>
    </Shell>
  );
}

// Stage 9 · C: leave types — one per line: CODE | Name | days a year | may go below zero (yes/no) | most days at a time (blank = no limit).
type LeaveTypeRow = { code: string; name: string; yearlyDays: number; allowNegative: boolean; maxDaysPerRequest: number | null };
export function LeaveTypesForm({ value, meta }: { value: { types: LeaveTypeRow[] } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  const text = (value?.types ?? []).map((x) => [x.code, x.name, x.yearlyDays, x.allowNegative ? 'yes' : 'no', x.maxDaysPerRequest ?? ''].join(' | ')).join('\n');
  const build = (fd: FormData) => ({
    types: s(fd, 'types').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [code = '', name = '', days = '', neg = '', max = ''] = l.split('|').map((x) => x.trim());
      return { code: code.toUpperCase(), name, yearlyDays: Number(days), allowNegative: /^y/i.test(neg), maxDaysPerRequest: max === '' ? null : Number(max) };
    }),
  });
  return (
    <Shell settingKey="hr.leaveTypes" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('leaveTypes')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('leaveTypesHint')}</p>
      <Field label={t('leaveTypesLines')} htmlFor="lt-t"><Textarea id="lt-t" name="types" rows={5} required defaultValue={text} /></Field>
    </Shell>
  );
}

// Stage 9 · D: payroll — salary components, how pay is cut for unpaid days, and the CA's PF / ESI / PT rates.
type PayComp = { code: string; name: string; pfWage: boolean; esiWage: boolean };
export function PayrollComponentsForm({ value, meta }: { value: { components: PayComp[] } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  const text = (value?.components ?? []).map((x) => [x.code, x.name, x.pfWage ? 'yes' : 'no', x.esiWage ? 'yes' : 'no'].join(' | ')).join('\n');
  const build = (fd: FormData) => ({
    components: s(fd, 'components').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [code = '', name = '', pf = '', esi = ''] = l.split('|').map((x) => x.trim());
      return { code: code.toUpperCase(), name, pfWage: /^y/i.test(pf), esiWage: /^y/i.test(esi) };
    }),
  });
  return (
    <Shell settingKey="payroll.components" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('payrollComponents')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('payrollComponentsHint')}</p>
      <Field label={t('payrollComponents')} htmlFor="pc-c"><Textarea id="pc-c" name="components" rows={5} required defaultValue={text} /></Field>
    </Shell>
  );
}

export function PayrollDayPayForm({ value, meta }: { value: { divisor: string; unpaidLeaveTypes: string[]; roundNetTo: string } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  const build = (fd: FormData) => ({
    divisor: s(fd, 'divisor'), roundNetTo: s(fd, 'roundNetTo'),
    unpaidLeaveTypes: s(fd, 'unpaid').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean),
  });
  return (
    <Shell settingKey="payroll.dayPay" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('payrollDayPay')}</h3>{ivNotSet(value, t)}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('payrollDivisor')} htmlFor="dp-d"><Select id="dp-d" name="divisor" defaultValue={value?.divisor ?? ''} required>
          <option value="" disabled>—</option><option value="CALENDAR">{t('payrollDivisorCalendar')}</option><option value="FIXED_26">26</option><option value="FIXED_30">30</option>
        </Select></Field>
        <Field label={t('payrollUnpaidTypes')} htmlFor="dp-u"><Input id="dp-u" name="unpaid" defaultValue={(value?.unpaidLeaveTypes ?? []).join(', ')} /></Field>
        <Field label={t('payrollRoundNet')} htmlFor="dp-r"><Select id="dp-r" name="roundNetTo" defaultValue={value?.roundNetTo ?? ''} required>
          <option value="" disabled>—</option><option value="RUPEE">{t('payrollRoundRupee')}</option><option value="PAISA">{t('payrollRoundPaisa')}</option>
        </Select></Field>
      </div>
    </Shell>
  );
}

type Stat = {
  pf: { employeeBps: number; employerBps: number; wageCeilingPaise: string | null; rounding: string } | null;
  esi: { employeeBps: number; employerBps: number; grossCeilingPaise: string; rounding: string } | null;
  pt: { slabs: { grossAbovePaise: string; monthlyPaise: string }[] } | null; caNote: string;
};
const pctToBps = (x: string) => Math.round(Number(x) * 100);
const rsToPaise = (x: string) => String(Math.round(Number(x.replace(/,/g, '')) * 100));
const paiseToRs = (p: string | null | undefined) => (p == null ? '' : String(Number(p) / 100));
export function PayrollStatutoryForm({ value, meta }: { value: Stat | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  const rounding = (id: string, name: string, v?: string) => (
    <Field label={t('payrollRounding')} htmlFor={id}><Select id={id} name={name} defaultValue={v ?? 'NEAREST_RUPEE'}>
      <option value="NEAREST_RUPEE">{t('payrollRoundNearest')}</option><option value="UP_RUPEE">{t('payrollRoundUp')}</option><option value="PAISA">{t('payrollRoundPaisa')}</option>
    </Select></Field>
  );
  const build = (fd: FormData) => ({
    pf: s(fd, 'pfEe') === '' ? null : { employeeBps: pctToBps(s(fd, 'pfEe')), employerBps: pctToBps(s(fd, 'pfEr')), wageCeilingPaise: s(fd, 'pfCap') === '' ? null : rsToPaise(s(fd, 'pfCap')), rounding: s(fd, 'pfRound') },
    esi: s(fd, 'esiEe') === '' ? null : { employeeBps: pctToBps(s(fd, 'esiEe')), employerBps: pctToBps(s(fd, 'esiEr')), grossCeilingPaise: rsToPaise(s(fd, 'esiCap')), rounding: s(fd, 'esiRound') },
    pt: s(fd, 'pt') === '' ? null : { slabs: s(fd, 'pt').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [a = '', m = ''] = l.split('|').map((x) => x.trim()); return { grossAbovePaise: rsToPaise(a), monthlyPaise: rsToPaise(m) }; }) },
    caNote: s(fd, 'caNote'),
  });
  return (
    <Shell settingKey="payroll.statutory" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('payrollStatutory')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('payrollStatutoryHint')}</p>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label={t('payrollPfEmployee')} htmlFor="st-pe"><Input id="st-pe" name="pfEe" inputMode="decimal" defaultValue={value?.pf ? value.pf.employeeBps / 100 : ''} /></Field>
        <Field label={t('payrollPfEmployer')} htmlFor="st-pr"><Input id="st-pr" name="pfEr" inputMode="decimal" defaultValue={value?.pf ? value.pf.employerBps / 100 : ''} /></Field>
        <Field label={t('payrollPfCeiling')} htmlFor="st-pc"><Input id="st-pc" name="pfCap" inputMode="decimal" defaultValue={paiseToRs(value?.pf?.wageCeilingPaise)} /></Field>
        {rounding('st-pR', 'pfRound', value?.pf?.rounding)}
        <Field label={t('payrollEsiEmployee')} htmlFor="st-ee"><Input id="st-ee" name="esiEe" inputMode="decimal" defaultValue={value?.esi ? value.esi.employeeBps / 100 : ''} /></Field>
        <Field label={t('payrollEsiEmployer')} htmlFor="st-er"><Input id="st-er" name="esiEr" inputMode="decimal" defaultValue={value?.esi ? value.esi.employerBps / 100 : ''} /></Field>
        <Field label={t('payrollEsiCeiling')} htmlFor="st-ec"><Input id="st-ec" name="esiCap" inputMode="decimal" defaultValue={paiseToRs(value?.esi?.grossCeilingPaise)} /></Field>
        {rounding('st-eR', 'esiRound', value?.esi?.rounding)}
      </div>
      <Field label={t('payrollPtSlabs')} htmlFor="st-pt"><Textarea id="st-pt" name="pt" rows={3} defaultValue={(value?.pt?.slabs ?? []).map((x) => `${paiseToRs(x.grossAbovePaise)} | ${paiseToRs(x.monthlyPaise)}`).join('\n')} /></Field>
      <Field label={t('payrollCaNote')} htmlFor="st-ca"><Input id="st-ca" name="caNote" minLength={3} required defaultValue={value?.caNote ?? ''} /></Field>
    </Shell>
  );
}

// Stage 9 · E: incentive rules — one per line: ROLE | SOURCE | ₹ per case | % of the amount; a monthly minimum and cap.
type IncRule = { role: string; source: string; perCasePaise: string; bps: number };
export function IncentiveRulesForm({ value, meta }: { value: { rules: IncRule[]; minimumPaise: string; capPaise: string | null } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  const text = (value?.rules ?? []).map((r) => [r.role, r.source, Number(r.perCasePaise) / 100, r.bps / 100].join(' | ')).join('\n');
  const build = (fd: FormData) => ({
    rules: s(fd, 'rules').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [role = '', source = '', perCase = '0', pct = '0'] = l.split('|').map((x) => x.trim());
      return { role: role.toUpperCase(), source: source.toUpperCase(), perCasePaise: rsToPaise(perCase || '0'), bps: pctToBps(pct || '0') };
    }),
    minimumPaise: rsToPaise(s(fd, 'min') || '0'), capPaise: s(fd, 'cap') === '' ? null : rsToPaise(s(fd, 'cap')),
  });
  return (
    <Shell settingKey="incentives.rules" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('incentiveRules')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('incentiveRulesHint')}</p>
      <Field label={t('incentiveRules')} htmlFor="ir-r"><Textarea id="ir-r" name="rules" rows={5} defaultValue={text} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('incentiveMinimum')} htmlFor="ir-m"><Input id="ir-m" name="min" inputMode="decimal" required defaultValue={paiseToRs(value?.minimumPaise)} /></Field>
        <Field label={t('incentiveCap')} htmlFor="ir-c"><Input id="ir-c" name="cap" inputMode="decimal" defaultValue={paiseToRs(value?.capPaise)} /></Field>
      </div>
    </Shell>
  );
}

// Stage 9 · F: advance limits and expense claim rules.
export function StaffAdvanceLimitsForm({ value, meta }: { value: { maxPaise: string; maxMonths: number; maxOpen: number } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  const build = (fd: FormData) => ({ maxPaise: rsToPaise(s(fd, 'max')), maxMonths: Number(s(fd, 'months')), maxOpen: Number(s(fd, 'open')) });
  return (
    <Shell settingKey="staffLoans.limits" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('advanceLimits')}</h3>{ivNotSet(value, t)}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('advanceMax')} htmlFor="al-m"><Input id="al-m" name="max" inputMode="decimal" required defaultValue={paiseToRs(value?.maxPaise)} /></Field>
        <Field label={t('advanceMonths')} htmlFor="al-n"><Input id="al-n" name="months" type="number" min={1} max={60} required defaultValue={value?.maxMonths ?? ''} /></Field>
        <Field label={t('advanceOpen')} htmlFor="al-o"><Input id="al-o" name="open" type="number" min={1} max={5} required defaultValue={value?.maxOpen ?? ''} /></Field>
      </div>
    </Shell>
  );
}

export function ExpenseClaimRulesForm({ value, meta }: { value: { categories: { code: string; name: string; maxPaise: string | null }[]; withinDays: number } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  const text = (value?.categories ?? []).map((c) => [c.code, c.name, paiseToRs(c.maxPaise)].join(' | ')).join('\n');
  const build = (fd: FormData) => ({
    categories: s(fd, 'cats').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [code = '', name = '', max = ''] = l.split('|').map((x) => x.trim());
      return { code: code.toUpperCase(), name, maxPaise: max === '' ? null : rsToPaise(max) };
    }),
    withinDays: Number(s(fd, 'days')),
  });
  return (
    <Shell settingKey="expenses.claims" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('claimRules')}</h3>{ivNotSet(value, t)}
      <p className="text-xs text-muted">{t('claimRulesHint')}</p>
      <Field label={t('claimCategories')} htmlFor="cr-c"><Textarea id="cr-c" name="cats" rows={4} required defaultValue={text} /></Field>
      <Field label={t('claimDays')} htmlFor="cr-d"><Input id="cr-d" name="days" type="number" min={1} max={365} required defaultValue={value?.withinDays ?? ''} /></Field>
    </Shell>
  );
}

// Stage 10 · B — document mismatches and risk signals.
export function KycMismatchActionForm({ value, meta }: { value: { mode: 'BLOCK_UNTIL_CLEARED' | 'WARN_ONLY' } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="kyc.mismatchAction" meta={meta} build={(fd) => ({ mode: s(fd, 'mode') })}>
      <h3 className="text-sm font-semibold">{t('mismatchAction')}</h3>{ivNotSet(value, t)}
      <Field label={t('mismatchActionMode')} htmlFor="km-m">
        <Select id="km-m" name="mode" required defaultValue={value?.mode ?? ''}>
          <option value="" disabled>—</option>
          {(['BLOCK_UNTIL_CLEARED', 'WARN_ONLY'] as const).map((m) => <option key={m} value={m}>{t(`mismatch_${m}`)}</option>)}
        </Select>
      </Field>
    </Shell>
  );
}

export function RiskSignalsForm({ value, meta }: { value: { enabled: boolean } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="ai.riskSignals" meta={meta} build={(fd) => ({ enabled: s(fd, 'on') === 'YES' })}>
      <h3 className="text-sm font-semibold">{t('riskSignals')}</h3>{ivNotSet(value, t)}
      <Field label={t('riskSignalsOn')} htmlFor="rs-on">
        <Select id="rs-on" name="on" required defaultValue={value ? (value.enabled ? 'YES' : 'NO') : ''}>
          <option value="" disabled>—</option><option value="YES">{t('yes')}</option><option value="NO">{t('no')}</option>
        </Select>
      </Field>
    </Shell>
  );
}

export function RiskSignalRulesForm({ value, meta }: { value: { oddFrom: string; oddTo: string; topUpsIn90Days: number; callEarlyDays: number } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  const build = (fd: FormData) => ({ oddFrom: s(fd, 'from'), oddTo: s(fd, 'to'), topUpsIn90Days: Number(s(fd, 'tops')), callEarlyDays: Number(s(fd, 'early')) });
  return (
    <Shell settingKey="ai.riskSignalRules" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('signalRules')}</h3>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label={t('oddFrom')} htmlFor="sr-f"><Input id="sr-f" name="from" type="time" required defaultValue={value?.oddFrom ?? ''} /></Field>
        <Field label={t('oddTo')} htmlFor="sr-t"><Input id="sr-t" name="to" type="time" required defaultValue={value?.oddTo ?? ''} /></Field>
        <Field label={t('topUps90')} htmlFor="sr-u"><Input id="sr-u" name="tops" type="number" min={1} max={50} required defaultValue={value?.topUpsIn90Days ?? ''} /></Field>
        <Field label={t('callEarlyDays')} htmlFor="sr-e"><Input id="sr-e" name="early" type="number" min={1} max={30} required defaultValue={value?.callEarlyDays ?? ''} /></Field>
      </div>
    </Shell>
  );
}

// Stage 10 · D — jewel photo match at a return.
export function JewelMismatchActionForm({ value, meta }: { value: { mode: 'HOLD_FOR_REVIEW' | 'WARN_ONLY' } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="ai.jewelMismatchAction" meta={meta} build={(fd) => ({ mode: s(fd, 'mode') })}>
      <h3 className="text-sm font-semibold">{t('jewelMismatch')}</h3>{ivNotSet(value, t)}
      <Field label={t('jewelMismatchMode')} htmlFor="jm-m">
        <Select id="jm-m" name="mode" required defaultValue={value?.mode ?? ''}>
          <option value="" disabled>—</option>
          {(['HOLD_FOR_REVIEW', 'WARN_ONLY'] as const).map((m) => <option key={m} value={m}>{t(`jewelMismatch_${m}`)}</option>)}
        </Select>
      </Field>
    </Shell>
  );
}

export function PhotoMatchForm({ value, meta }: { value: { requiredAtReturn: boolean; passFromPct: number; warnFromPct: number } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  const build = (fd: FormData) => ({ requiredAtReturn: s(fd, 'req') === 'YES', passFromPct: Number(s(fd, 'pass')), warnFromPct: Number(s(fd, 'warn')) });
  return (
    <Shell settingKey="ai.photoMatch" meta={meta} build={build}>
      <h3 className="text-sm font-semibold">{t('photoMatch')}</h3>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('photoRequired')} htmlFor="pm-r">
          <Select id="pm-r" name="req" required defaultValue={value ? (value.requiredAtReturn ? 'YES' : 'NO') : ''}>
            <option value="" disabled>—</option><option value="YES">{t('yes')}</option><option value="NO">{t('no')}</option>
          </Select>
        </Field>
        <Field label={t('photoPass')} htmlFor="pm-p"><Input id="pm-p" name="pass" type="number" min={50} max={100} required defaultValue={value?.passFromPct ?? ''} /></Field>
        <Field label={t('photoWarn')} htmlFor="pm-w"><Input id="pm-w" name="warn" type="number" min={0} max={100} required defaultValue={value?.warnFromPct ?? ''} /></Field>
      </div>
    </Shell>
  );
}

// Stage 10 · F — morning brief recipients and the Ask limit.
export function BriefRecipientsForm({ value, meta }: { value: { who: 'MDS' | 'MDS_AND_OH' } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="ai.morningBrief.recipients" meta={meta} build={(fd) => ({ who: s(fd, 'who') })}>
      <h3 className="text-sm font-semibold">{t('briefRecipients')}</h3>{ivNotSet(value, t)}
      <Field label={t('briefWho')} htmlFor="br-w">
        <Select id="br-w" name="who" required defaultValue={value?.who ?? ''}>
          <option value="" disabled>—</option>
          {(['MDS', 'MDS_AND_OH'] as const).map((m) => <option key={m} value={m}>{t(`brief_${m}`)}</option>)}
        </Select>
      </Field>
    </Shell>
  );
}

export function AskLimitForm({ value, meta }: { value: { perDay: number } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="ai.ask" meta={meta} build={(fd) => ({ perDay: Number(s(fd, 'n')) })}>
      <h3 className="text-sm font-semibold">{t('askLimit')}</h3>
      <Field label={t('askPerDay')} htmlFor="ak-n"><Input id="ak-n" name="n" type="number" min={1} max={500} required defaultValue={value?.perDay ?? ''} /></Field>
    </Shell>
  );
}

// Stage 11 · A — payment link rules.
export function PaymentLinkRulesForm({ value, meta }: { value: { amount: 'DUE_NOW' | 'STAFF_ENTERS'; validityDays: number } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="onlinePayments.links" meta={meta} build={(fd) => ({ amount: s(fd, 'amount'), validityDays: Number(s(fd, 'days')) })}>
      <h3 className="text-sm font-semibold">{t('linkRules')}</h3>{ivNotSet(value, t)}
      <Field label={t('linkAmount')} htmlFor="pl-a">
        <Select id="pl-a" name="amount" required defaultValue={value?.amount ?? ''}>
          <option value="" disabled>—</option>
          {(['DUE_NOW', 'STAFF_ENTERS'] as const).map((m) => <option key={m} value={m}>{t(`linkAmount_${m}`)}</option>)}
        </Select>
      </Field>
      <Field label={t('linkDays')} htmlFor="pl-d"><Input id="pl-d" name="days" type="number" min={1} max={30} required defaultValue={value?.validityDays ?? ''} /></Field>
    </Shell>
  );
}

// Stage 11 · B — who decides refunds.
export function RefundRulesForm({ value, meta }: { value: { ohAbovePaise: string } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="onlinePayments.refunds" meta={meta} build={(fd) => ({ ohAbovePaise: String(Math.round(Number(s(fd, 'rs')) * 100)) })}>
      <h3 className="text-sm font-semibold">{t('refundRules')}</h3>{ivNotSet(value, t)}
      <Field label={t('refundOhAbove')} htmlFor="rr-a"><Input id="rr-a" name="rs" type="number" min={0} step="1" required defaultValue={value ? Number(value.ohAbovePaise) / 100 : ''} /></Field>
    </Shell>
  );
}

// Stage 11 · C — WhatsApp: who may get API messages; hours and daily limit.
export function WhatsappConsentForm({ value, meta }: { value: { api: 'RECORDED_CONSENT_ONLY' | 'ALL_WITH_WHATSAPP' } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="whatsapp.consent" meta={meta} build={(fd) => ({ api: s(fd, 'api') })}>
      <h3 className="text-sm font-semibold">{t('waConsent')}</h3>{ivNotSet(value, t)}
      <Field label={t('waConsentWho')} htmlFor="wa-c">
        <Select id="wa-c" name="api" required defaultValue={value?.api ?? ''}>
          <option value="" disabled>—</option>
          {(['RECORDED_CONSENT_ONLY', 'ALL_WITH_WHATSAPP'] as const).map((m) => <option key={m} value={m}>{t(`wa_${m}`)}</option>)}
        </Select>
      </Field>
    </Shell>
  );
}

export function WhatsappRulesForm({ value, meta }: { value: { fromHour: number; toHour: number; perDay: number } | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="whatsapp.rules" meta={meta} build={(fd) => ({ fromHour: Number(s(fd, 'from')), toHour: Number(s(fd, 'to')), perDay: Number(s(fd, 'n')) })}>
      <h3 className="text-sm font-semibold">{t('waRules')}</h3>
      <Field label={t('waFrom')} htmlFor="wa-f"><Input id="wa-f" name="from" type="number" min={0} max={23} required defaultValue={value?.fromHour ?? ''} /></Field>
      <Field label={t('waTo')} htmlFor="wa-t"><Input id="wa-t" name="to" type="number" min={1} max={24} required defaultValue={value?.toHour ?? ''} /></Field>
      <Field label={t('waPerDay')} htmlFor="wa-n"><Input id="wa-n" name="n" type="number" min={1} max={10} required defaultValue={value?.perDay ?? ''} /></Field>
    </Shell>
  );
}

// Stage 11 · D — which role's inbox gets each kind of WhatsApp message.
const WA_TEAMS = ['PAYMENTS', 'DOCUMENTS', 'COMPLAINTS', 'GENERAL'] as const;
const WA_ROLES = ['OPERATIONS', 'ACCOUNTS', 'COLLECTION', 'COMPLIANCE', 'OH'] as const;
export function WhatsappRoutingForm({ value, meta }: { value: Record<(typeof WA_TEAMS)[number], (typeof WA_ROLES)[number]> | null; meta: SettingMeta }) {
  const t = useTranslations('settings.paymentsDesk');
  return (
    <Shell settingKey="whatsapp.routing" meta={meta} build={(fd) => Object.fromEntries(WA_TEAMS.map((x) => [x, s(fd, x)]))}>
      <h3 className="text-sm font-semibold">{t('waRouting')}</h3>{ivNotSet(value, t)}
      {WA_TEAMS.map((x) => (
        <Field key={x} label={t(`waTeam_${x}`)} htmlFor={`wr-${x}`}>
          <Select id={`wr-${x}`} name={x} required defaultValue={value?.[x] ?? ''}>
            <option value="" disabled>—</option>
            {WA_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
          </Select>
        </Field>
      ))}
    </Shell>
  );
}
