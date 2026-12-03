'use client';
// Owner: 3a track A. Scheme editor (config v2): every money-changing choice is required and starts unchosen;
// each option has plain-English help; a live sample shows the interest these rules charge.
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  ALLOCATION_BUCKETS, ANNUAL_TO_DAILY, DAY_COUNT_RULES, EMI_METHODS, FIRST_STUB_CYCLES, INTEREST_BASES, PART_MONTH_AFTER_BY_DAYS_RULES, PART_MONTH_APPLIES_ON, PART_MONTH_CHARGES, INTEREST_DUE_CYCLE_KINDS, LOAN_TYPES, MONTHLY_TO_DAILY, MONTH_COUNTING_RULES,
  PENAL_BASES, PENAL_FROM, PENAL_START_RULES, ROUNDING_MODES, ROUNDING_SCOPES, ROUNDING_TIE_BREAKS, TENURE_UNITS, missingSchemeRules,
  type EmiSchemeConfig, type LoanType, type SchemeConfigV2Field, type StoredSchemeConfig,
} from '@mmgc/domain';
import { Alert, Field, Input, Select } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { ConfirmButton } from '@/components/confirm-button';
import { addSchemeVersionAction, createSchemeAction, setSchemeActiveAction } from './actions';
import { ChoiceGroup } from './choice-group';
import { EMPTY_STATE, buildConfig, editorFieldOf, stateFromStored, visibleFields, withMmgcStandard, type EditorErrors, type EditorState } from './scheme-editor-model';
import { SchemePreview } from './scheme-preview';
import { EMPTY_EMI_STATE, buildEmiConfig, emiEditorFieldOf, emiStateFromConfig, type EmiEditorState } from './emi-scheme-model';
import { EmiSchemeSection } from './emi-scheme-section';

export interface SchemeFormProps {
  mode: 'create' | 'version';
  schemeId?: string;
  nextVersion?: number;
  loanType?: LoanType;
  /** The latest version, parsed on read (v1 rows upgraded, with `assumed` listing the rules to choose); null if unreadable. */
  config?: StoredSchemeConfig | null;
  /** Why the latest version could not be read (the form then starts empty). */
  configError?: string | null;
  concerns: { id: string; code: string }[];
  purities: { ppt: number; label: string }[];
  /** Today (IST) — the sample's default loan date. */
  today: string;
  /** Changes when a new version is saved so the fields re-initialise, while the "Saved." message stays. */
  formKey?: string | number;
  /** Stage 3b (track E): a non-gold scheme's latest EMI settings; `emiNeeded` = saved before EMI settings existed. */
  emi?: EmiSchemeConfig | null;
  emiNeeded?: boolean;
}

export function SchemeForm({ mode, schemeId, nextVersion, loanType: fixedType, config, configError, concerns, purities, today, formKey, emi, emiNeeded }: SchemeFormProps) {
  const t = useTranslations('schemes');
  const tl = useTranslations('loanTypes');
  const router = useRouter();
  const [loanType, setLoanType] = useState<LoanType>(fixedType ?? 'GOLD');
  const [st, setSt] = useState<EditorState>(() => (config ? stateFromStored(config) : EMPTY_STATE));
  const set = <K extends keyof EditorState>(k: K, v: EditorState[K]) => setSt((s) => ({ ...s, [k]: v }));
  const gold = loanType === 'GOLD';
  const vis = visibleFields(st);
  const built = useMemo(() => buildConfig(st, loanType, purities), [st, loanType, purities]);
  // Non-gold schemes (track E): the EMI section's own state and config (every EMI rule chosen; nothing preselected).
  const [emiSt, setEmiSt] = useState<EmiEditorState>(() => (emi ? emiStateFromConfig(emi) : EMPTY_EMI_STATE));
  const setEmi = <K extends keyof EmiEditorState>(k: K, v: EmiEditorState[K]) => setEmiSt((s) => ({ ...s, [k]: v }));
  const builtEmi = useMemo(() => buildEmiConfig(emiSt), [emiSt]);
  const te = useTranslations('emi.scheme');

  // Problems found in the browser, shown after the first save attempt; keyed by editor field.
  const [localErrors, setLocalErrors] = useState<EditorErrors | null>(null);
  const prepare = (fd: FormData) => {
    setLocalErrors(gold ? built.errors : builtEmi.errors);
    const cfg = gold ? built.config : builtEmi.config;
    if (!cfg) throw new Error(t('fixFields'));
    fd.set('config', JSON.stringify(cfg));
    fd.set('loanType', loanType);
    if (schemeId) fd.set('schemeId', schemeId);
    // The version this editor shows; the server refuses the save if someone else added one meanwhile.
    if (mode === 'version' && nextVersion) fd.set('expectedVersion', String(nextVersion - 1));
  };
  const create = useFormAction(createSchemeAction, IDLE as ActionState<{ schemeId: string }>, { prepare });
  const version = useFormAction(addSchemeVersionAction, IDLE as ActionState, { prepare });
  const { state, pending, clientError, onSubmit } = mode === 'create' ? create : version;
  const created = create.state;
  useEffect(() => {
    if (created.status === 'ok' && created.data) router.replace(`/admin/schemes?open=${created.data.schemeId}`, { scroll: false });
  }, [created, router]);

  // Live re-check once the user has tried to save, so fixed fields clear as they go.
  const shownLocal = localErrors ? (gold ? built.errors : builtEmi.errors) : null;
  const fe: Record<string, string> = {};
  if (clientError && shownLocal) {
    for (const [k, e] of Object.entries(shownLocal)) fe[k] = 'code' in e ? (gold ? t(`required.${e.code}`) : te(`errors.${e.code}`, 'params' in e ? (e.params as Record<string, number> | undefined) : undefined)) : e.message;
  } else if (state.status === 'error' && state.fieldErrors) {
    for (const [k, m] of Object.entries(state.fieldErrors)) fe[gold ? editorFieldOf(k) : emiEditorFieldOf(k)] ??= m;
  }
  const shown = new Set([
    'interestBasis', 'rate', 'dayCount', 'monthlyToDaily', 'annualToDaily', 'partMonth', 'partMonthDays', 'partMonthAppliesOn', 'partMonthCharge',
    'partMonthAfterByDays',
    'monthCounting', 'minimumDays', 'graceDays', 'penalRate', 'penalBasis', 'penalStart', 'penalFrom', 'dueKind', 'dueDays', 'firstStubCycle',
    'roundingMode', 'roundingTieBreak', 'roundingApplies',
    'allocation', 'tenureUnit', 'tenureCount', 'minAmount', 'maxAmount',
    ...(mode === 'create' ? ['code', 'name', 'concernId'] : []),
    ...(gold ? ['maxLtv', 'loanPerGramPaise', ...purities.map((p) => `loanPerGramPaise.${p.ppt}`)] : Object.keys(EMPTY_EMI_STATE)),
  ]);
  const extra = Object.entries(fe).filter(([k]) => !shown.has(k)).map(([, m]) => m);
  const alertText = [clientError ?? (state.status === 'error' ? state.message : ''), ...extra]
    .filter((m, i, a) => m && a.indexOf(m) === i).join(' ');

  const tx = t as unknown as (key: string) => string;
  const opts = <T extends string>(group: string, values: readonly T[]) =>
    values.map((value) => ({ value, label: tx(`options.${group}.${value}.label`), help: tx(`options.${group}.${value}.help`) }));
  const choice = <K extends keyof EditorState>(k: K, group: string, values: readonly string[], legend: string, hint?: string) => (
    <ChoiceGroup
      name={String(k)} legend={legend} hint={hint} options={opts(group, values)} value={st[k] as string}
      onChange={(v) => set(k, v as EditorState[K])} error={fe[String(k)]}
    />
  );
  const text = (k: 'rate' | 'minimumDays' | 'graceDays' | 'penalRate' | 'partMonthDays' | 'dueDays' | 'tenureCount' | 'maxLtv' | 'minAmount' | 'maxAmount',
    label: string, hint?: string, numeric = false) => (
    <Field label={label} htmlFor={`sc-${k}`} hint={hint} error={fe[k]}>
      <Input id={`sc-${k}`} inputMode={numeric ? 'numeric' : 'decimal'} value={st[k]} onChange={(e) => set(k, e.target.value)} />
    </Field>
  );
  const assumed = gold ? config?.assumed ?? [] : [];
  // Rules added after this version was saved (money review, 2 Dec; required, no default): not bookable until chosen.
  const missing = gold && config && assumed.length === 0 ? missingSchemeRules(config.config) : [];
  const section = 'space-y-4 border-t border-line pt-4';

  return (
    <form key={formKey} method="post" onSubmit={onSubmit} className="space-y-4" noValidate>
      {configError && (
        <Alert tone="danger">
          <p className="font-medium">{t('unreadableTitle')}</p>
          <p className="mt-1">{t('unreadableBody', { error: configError })}</p>
        </Alert>
      )}
      {assumed.length > 0 && (
        <Alert tone="warn">
          <p className="font-medium">{t('upgradeTitle')}</p>
          <p className="mt-1">{t('upgradeBody')}</p>
          <ul className="mt-1 list-disc pl-5">
            {assumed.map((f: SchemeConfigV2Field) => <li key={f}>{t(`fields.${f}`)}</li>)}
          </ul>
        </Alert>
      )}
      {missing.length > 0 && (
        <Alert tone="warn">
          <p className="font-medium">{t('missingTitle')}</p>
          <p className="mt-1">{t('missingBody')}</p>
          <ul className="mt-1 list-disc pl-5">
            {missing.map((f: SchemeConfigV2Field) => <li key={f}>{t(`fields.${f}`)}</li>)}
          </ul>
        </Alert>
      )}
      {!gold && emiNeeded && (
        <Alert tone="warn">
          <p className="font-medium">{te('neededTitle')}</p>
          <p className="mt-1">{te('neededBody')}</p>
        </Alert>
      )}
      {mode === 'create' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('code')} htmlFor="sc-code" error={fe.code}><Input id="sc-code" name="code" required /></Field>
          <Field label={t('name')} htmlFor="sc-name" error={fe.name}><Input id="sc-name" name="name" required /></Field>
          <Field label={t('concern')} htmlFor="sc-concern" error={fe.concernId}>
            <Select id="sc-concern" name="concernId">{concerns.map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}</Select>
          </Field>
          <Field label={t('loanType')} htmlFor="sc-type">
            <Select id="sc-type" value={loanType} onChange={(e) => setLoanType(e.target.value as LoanType)}>
              {LOAN_TYPES.map((lt) => <option key={lt} value={lt}>{tl(lt)}</option>)}
            </Select>
          </Field>
        </div>
      )}

      {gold && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-sunken p-3">
          <p className="flex-1 text-sm text-muted">{t('mmgcStandard.hint')}</p>
          <button type="button" className="min-h-11 rounded-lg border border-line bg-surface px-3 text-sm font-medium hover:bg-navy-soft focus-visible:outline-2 focus-visible:outline-accent"
            onClick={() => setSt((s) => withMmgcStandard(s))}>
            {t('mmgcStandard.button')}
          </button>
        </div>
      )}
      {!gold && <EmiSchemeSection state={emiSt} set={setEmi} errors={fe} today={today} />}
      {gold && (<>
      <div className={section}>
        <h4 className="text-sm font-semibold">{t('rulesInterest')}</h4>
        {choice('interestBasis', 'interestBasis', INTEREST_BASES, t('fields.interestBasis'))}
        {text('rate', t('fields.rate'), t('rateHint'))}
        {choice('dayCount', 'dayCount', DAY_COUNT_RULES, t('fields.dayCount'))}
        {vis.monthlyToDaily && choice('monthlyToDaily', 'monthlyToDaily', MONTHLY_TO_DAILY, t('fields.monthlyToDaily'))}
        {vis.annualToDaily && choice('annualToDaily', 'annualToDaily', ANNUAL_TO_DAILY, t('fields.annualToDaily'))}
        {vis.partMonth && choice('partMonth', 'partMonth', ['OFF', 'ON'] as const, t('fields.partMonthAsFull'))}
        {vis.partMonthDays && text('partMonthDays', t('fields.partMonthDays'), t('hints.partMonthDays'), true)}
        {vis.partMonthAppliesOn && choice('partMonthAppliesOn', 'partMonthAppliesOn', PART_MONTH_APPLIES_ON, t('fields.partMonthAppliesOn'))}
        {vis.partMonthCharge && choice('partMonthCharge', 'partMonthCharge', PART_MONTH_CHARGES, t('fields.partMonthCharge'))}
        {vis.partMonthAfterByDays && choice('partMonthAfterByDays', 'partMonthAfterByDays', PART_MONTH_AFTER_BY_DAYS_RULES,
          t('fields.partMonthAfterByDays'), t('hints.partMonthAfterByDays'))}
        {text('minimumDays', t('fields.minimumDays'), t('hints.minimumDays'), true)}
      </div>

      <div className={section}>
        <h4 className="text-sm font-semibold">{t('rulesDue')}</h4>
        {choice('dueKind', 'dueKind', INTEREST_DUE_CYCLE_KINDS, t('fields.interestDueCycle'))}
        {vis.dueDays && text('dueDays', t('fields.dueDays'), undefined, true)}
        {vis.firstStubCycle && choice('firstStubCycle', 'firstStubCycle', FIRST_STUB_CYCLES, t('fields.firstStubCycle'))}
        {choice('tenureUnit', 'tenureUnit', TENURE_UNITS, t('fields.tenureUnit'))}
        {text('tenureCount', t('fields.tenureCount'), undefined, true)}
        {vis.monthCounting && choice('monthCounting', 'monthCounting', MONTH_COUNTING_RULES, t('fields.monthCounting'), t('hints.monthCounting'))}
      </div>

      <div className={section}>
        <h4 className="text-sm font-semibold">{t('rulesPenal')}</h4>
        {text('graceDays', t('fields.graceDays'), t('hints.graceDays'), true)}
        {text('penalRate', t('fields.penalRateBps'), t('hints.penalRate'))}
        {vis.penal && choice('penalBasis', 'penalBasis', PENAL_BASES, t('fields.penalBasis'))}
        {vis.penal && choice('penalStart', 'penalStart', PENAL_START_RULES, t('fields.penalStart'))}
        {vis.penal && choice('penalFrom', 'penalFrom', PENAL_FROM, t('fields.penalFrom'))}
      </div>

      <div className={section}>
        <h4 className="text-sm font-semibold">{t('rulesRounding')}</h4>
        {choice('roundingMode', 'roundingMode', ROUNDING_MODES, t('fields.roundingMode'))}
        {vis.roundingTieBreak && choice('roundingTieBreak', 'roundingTieBreak', ROUNDING_TIE_BREAKS, t('fields.roundingTieBreak'))}
        {choice('roundingApplies', 'roundingApplies', ROUNDING_SCOPES, t('fields.roundingApplies'))}
        {vis.perDayRupeeWarning && <Alert tone="warn">{t('perDayRupeeWarning')}</Alert>}
        <fieldset className="space-y-2" aria-describedby={fe.allocation ? 'sc-allocation-error' : undefined}>
          <legend className="text-sm font-medium">{t('fields.allocationOrder')}</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            {([0, 1, 2] as const).map((i) => (
              <Field key={i} label={t(`fields.allocation${i + 1}`)} htmlFor={`sc-alloc-${i}`}>
                <Select
                  id={`sc-alloc-${i}`} value={st.allocation[i]} aria-invalid={!!fe.allocation}
                  onChange={(e) => {
                    const next = [...st.allocation] as EditorState['allocation'];
                    next[i] = e.target.value as EditorState['allocation'][number];
                    set('allocation', next);
                  }}
                >
                  <option value="">{t('choose')}</option>
                  {ALLOCATION_BUCKETS.map((b) => <option key={b} value={b}>{t(`buckets.${b}`)}</option>)}
                </Select>
              </Field>
            ))}
          </div>
          {fe.allocation && <p id="sc-allocation-error" role="alert" className="text-xs text-danger">{fe.allocation}</p>}
        </fieldset>
      </div>

      <div className={section}>
        <h4 className="text-sm font-semibold">{t('rulesLending')}</h4>
        <div className="grid gap-4 sm:grid-cols-2">
          {text('minAmount', t('fields.minAmount'), t('hints.amountLimit'))}
          {text('maxAmount', t('fields.maxAmount'), t('hints.amountLimit'))}
          {gold && text('maxLtv', t('fields.maxLtv'))}
        </div>
        {!gold && choice('emiMethod', 'emiMethod', EMI_METHODS, t('fields.emiMethod'))}
        {gold && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('loanPerGram')}</legend>
            <p className="text-xs text-muted">{t('loanPerGramHint')}</p>
            <div className="grid gap-4 sm:grid-cols-3">
              {purities.map((p) => (
                <Field key={p.ppt} label={p.label} htmlFor={`lpg-${p.ppt}`} error={fe[`loanPerGramPaise.${p.ppt}`]}>
                  <Input
                    id={`lpg-${p.ppt}`} inputMode="decimal" value={st.lpg[String(p.ppt)] ?? ''}
                    onChange={(e) => set('lpg', { ...st.lpg, [String(p.ppt)]: e.target.value })}
                  />
                </Field>
              ))}
            </div>
            {fe.loanPerGramPaise && <p role="alert" className="text-xs text-danger">{fe.loanPerGramPaise}</p>}
          </fieldset>
        )}
      </div>

      <SchemePreview config={built.config} today={today} />
      </>)}

      {alertText && <Alert tone="danger">{alertText}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      <SubmitButton pending={pending}>
        {mode === 'create' ? t('create') : t('newVersion', { next: nextVersion ?? 2 })}
      </SubmitButton>
    </form>
  );
}

export function SchemeActiveForm({ schemeId, active }: { schemeId: string; active: boolean }) {
  const t = useTranslations();
  const { state, pending, onSubmit } = useFormAction(setSchemeActiveAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="schemeId" value={schemeId} />
      <input type="hidden" name="active" value={active ? 'false' : 'true'} />
      {active ? (
        <ConfirmButton label={t('schemes.deactivate')} confirmLabel={t('schemes.deactivateConfirm')} cancelLabel={t('common.cancel')} resetKey={schemeId} pending={pending} />
      ) : (
        <SubmitButton variant="secondary" pending={pending}>{t('schemes.activate')}</SubmitButton>
      )}
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
    </form>
  );
}
