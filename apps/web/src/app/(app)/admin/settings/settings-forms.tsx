'use client';
import { useState, type ReactNode } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { LOAN_TYPES, formatBps, formatINR, parsePercentToBps, parseRupees } from '@mmgc/domain';
import { Alert, Button, Field, Input, Select, Textarea } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { updateSettingAction } from './actions';

export interface SettingMeta { version: number; updatedBy: string | null; updatedAt: string | null }

const s = (fd: FormData, k: string) => String(fd.get(k) ?? '');
const int = (fd: FormData, k: string) => Number.parseInt(s(fd, k), 10);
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

export function LtvBandsForm({ value, meta }: { value: { safeBelowBps: number; watchBelowBps: number; highBelowBps: number }; meta: SettingMeta }) {
  const t = useTranslations('settings.ltv');
  const pct = (b: number) => formatBps(b).replace('%', '');
  return (
    <Shell settingKey="ltv.bands" meta={meta} build={(fd) => ({ safeBelowBps: parsePercentToBps(s(fd, 'safe')), watchBelowBps: parsePercentToBps(s(fd, 'watch')), highBelowBps: parsePercentToBps(s(fd, 'high')) })}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('safeBelow')} htmlFor="ltv-safe"><Input id="ltv-safe" name="safe" inputMode="decimal" defaultValue={pct(value.safeBelowBps)} /></Field>
        <Field label={t('watchBelow')} htmlFor="ltv-watch"><Input id="ltv-watch" name="watch" inputMode="decimal" defaultValue={pct(value.watchBelowBps)} /></Field>
        <Field label={t('highBelow')} htmlFor="ltv-high"><Input id="ltv-high" name="high" inputMode="decimal" defaultValue={pct(value.highBelowBps)} /></Field>
      </div>
      <p className="text-xs text-muted">{t('preview', { safe: formatBps(value.safeBelowBps), watch: formatBps(value.watchBelowBps), high: formatBps(value.highBelowBps) })}</p>
    </Shell>
  );
}

export function ApprovalLimitsForm({ value, meta }: { value: { ohMaxPaise: string }; meta: SettingMeta }) {
  const t = useTranslations('settings.approval');
  return (
    <Shell settingKey="approval.limits" meta={meta} build={(fd) => ({ ohMaxPaise: paise(fd, 'ohMax') })}>
      <Field label={t('ohMax')} htmlFor="ap-oh"><Input id="ap-oh" name="ohMax" inputMode="decimal" defaultValue={rupees(value.ohMaxPaise)} className="max-w-xs" /></Field>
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
  const [rows, setRows] = useState(value.map((v, i) => ({ ...v, key: i })));
  return (
    <Shell settingKey="gold.purities" meta={meta} build={(fd) => rows.map((r) => ({ ppt: int(fd, `ppt-${r.key}`), label: s(fd, `label-${r.key}`) }))}>
      <div className="space-y-2">
        {rows.map((r) => (
          <div key={r.key} className="grid grid-cols-[8rem_1fr_auto] items-end gap-3">
            <Field label={t('ppt')} htmlFor={`ppt-${r.key}`}><Input id={`ppt-${r.key}`} name={`ppt-${r.key}`} inputMode="numeric" defaultValue={r.ppt} /></Field>
            <Field label={t('label')} htmlFor={`label-${r.key}`}><Input id={`label-${r.key}`} name={`label-${r.key}`} defaultValue={r.label} /></Field>
            <Button variant="ghost" onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>{tc('remove')}</Button>
          </div>
        ))}
        <Button variant="secondary" size="sm" onClick={() => setRows([...rows, { ppt: 0, label: '', key: Date.now() }])}>{t('add')}</Button>
      </div>
    </Shell>
  );
}

interface SeriesRow { concernCode: string; loanType: (typeof LOAN_TYPES)[number]; prefix: string; nextNumber: number; padding: number }

export function LoanSeriesForm({ value, meta, concernCodes }: { value: SeriesRow[]; meta: SettingMeta; concernCodes: string[] }) {
  const t = useTranslations('settings.series');
  const tl = useTranslations('loanTypes');
  const tc = useTranslations('common');
  const [rows, setRows] = useState(value.map((v, i) => ({ ...v, key: i })));
  return (
    <Shell
      settingKey="loan.series"
      meta={meta}
      build={(fd) => rows.map((r) => ({
        concernCode: s(fd, `c-${r.key}`), loanType: s(fd, `t-${r.key}`), prefix: s(fd, `p-${r.key}`).toUpperCase(),
        nextNumber: int(fd, `n-${r.key}`), padding: int(fd, `d-${r.key}`),
      }))}
    >
      <div className="space-y-3">
        {rows.length === 0 && <p className="text-sm text-muted">{t('empty')}</p>}
        {rows.map((r) => (
          <div key={r.key} className="grid gap-3 sm:grid-cols-[7rem_8rem_7rem_8rem_5rem_auto] sm:items-end">
            <Field label={t('concern')} htmlFor={`c-${r.key}`}>
              <Select id={`c-${r.key}`} name={`c-${r.key}`} defaultValue={r.concernCode}>{concernCodes.map((c) => <option key={c}>{c}</option>)}</Select>
            </Field>
            <Field label={t('loanType')} htmlFor={`t-${r.key}`}>
              <Select id={`t-${r.key}`} name={`t-${r.key}`} defaultValue={r.loanType}>{LOAN_TYPES.map((lt) => <option key={lt} value={lt}>{tl(lt)}</option>)}</Select>
            </Field>
            <Field label={t('prefix')} htmlFor={`p-${r.key}`}><Input id={`p-${r.key}`} name={`p-${r.key}`} defaultValue={r.prefix} /></Field>
            <Field label={t('nextNumber')} htmlFor={`n-${r.key}`}><Input id={`n-${r.key}`} name={`n-${r.key}`} inputMode="numeric" defaultValue={r.nextNumber} /></Field>
            <Field label={t('padding')} htmlFor={`d-${r.key}`}><Input id={`d-${r.key}`} name={`d-${r.key}`} inputMode="numeric" defaultValue={r.padding} /></Field>
            <Button variant="ghost" onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>{tc('remove')}</Button>
          </div>
        ))}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setRows([...rows, { concernCode: concernCodes[0] ?? '', loanType: 'GOLD', prefix: '', nextNumber: 1, padding: 0, key: Date.now() }])}
        >
          {t('add')}
        </Button>
      </div>
    </Shell>
  );
}

const SAMPLE = { name: 'Srinivasan', staff: 'Dheepak', company: ' from MMGC', type: 'gold', loan: 'GRC 5261', due: '18,900', months: ' (34 months interest)' };

export function TemplatesForm({ value, meta, placeholders }: { value: { reminder: string }; meta: SettingMeta; placeholders: readonly string[] }) {
  const t = useTranslations('settings.templates');
  const [text, setText] = useState(value.reminder);
  const preview = text.replace(/\{(\w+)\}/g, (m, k: string) => (k in SAMPLE ? SAMPLE[k as keyof typeof SAMPLE] : m));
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

export function SlaForm({ value, meta }: { value: { approvalOh: number; approvalMd: number; takeoverOpen: number; packetInTransit: number }; meta: SettingMeta }) {
  const t = useTranslations('settings.sla');
  const keys = ['approvalOh', 'approvalMd', 'takeoverOpen', 'packetInTransit'] as const;
  return (
    <Shell settingKey="sla.hours" meta={meta} build={(fd) => Object.fromEntries(keys.map((k) => [k, int(fd, k)]))}>
      <div className="grid gap-4 sm:grid-cols-2">
        {keys.map((k) => (
          <Field key={k} label={t(k)} htmlFor={`sla-${k}`}><Input id={`sla-${k}`} name={k} inputMode="numeric" defaultValue={value[k]} /></Field>
        ))}
      </div>
    </Shell>
  );
}
