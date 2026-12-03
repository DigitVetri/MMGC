'use client';
// Owner: 3b track E. The scheme editor's EMI section (unsecured / bike / car schemes): every EMI choice required, no
// preselection, plain-English help, and a sample schedule (₹1,00,000) under the rules chosen. REDUCING only (1.8).
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { EmiScheduleError, buildEmiSchedule, formatINR, type EmiAllocationBucket } from '@mmgc/domain';
import { Field, Input, Select } from '@mmgc/ui';
import { ChoiceGroup } from './choice-group';
import { buildEmiConfig, emiVisibleFields, type EmiEditorState } from './emi-scheme-model';

const SAMPLE_PAISE = 10_000_000n;

export function EmiSchemeSection({
  state: s, set, errors, today,
}: {
  state: EmiEditorState;
  set: <K extends keyof EmiEditorState>(k: K, v: EmiEditorState[K]) => void;
  /** Field key → message (already translated). */
  errors: Record<string, string>;
  today: string;
}) {
  const t = useTranslations('emi.scheme');
  const tx = t as unknown as (key: string, v?: Record<string, string | number>) => string;
  const vis = emiVisibleFields(s);
  const opts = <T extends string>(group: string, values: readonly T[]) =>
    values.map((value) => ({ value, label: tx(`options.${group}.${value}.label`), help: tx(`options.${group}.${value}.help`) }));
  const choice = <K extends keyof EmiEditorState>(k: K, values: readonly string[]) => (
    <ChoiceGroup name={`emi-${String(k)}`} legend={tx(`fields.${String(k)}`)} hint={tx(`hints.${String(k)}`)} options={opts(String(k), values)}
      value={s[k] as string} onChange={(v) => set(k, v as EmiEditorState[K])} error={errors[String(k)]} />
  );
  const text = (k: keyof EmiEditorState, numeric = false) => (
    <Field label={tx(`fields.${String(k)}`)} htmlFor={`emi-${String(k)}`} hint={tx(`hints.${String(k)}`)} error={errors[String(k)]}>
      <Input id={`emi-${String(k)}`} inputMode={numeric ? 'numeric' : 'decimal'} value={s[k] as string} onChange={(e) => set(k, e.target.value as never)} />
    </Field>
  );
  const section = 'space-y-4 border-t border-line pt-4';

  // The sample schedule: ₹1,00,000 for 12 months (or the nearest tenure the scheme allows), paid out today.
  const preview = useMemo(() => {
    const built = buildEmiConfig(s);
    if (!built.config) return null;
    const n = Math.min(Math.max(12, built.config.tenureMonths.min), built.config.tenureMonths.max);
    try {
      return { n, schedule: buildEmiSchedule({ principalPaise: SAMPLE_PAISE, disbursedOn: today, tenureMonths: n, config: built.config }), error: null };
    } catch (e) {
      // Final review P-M16: the schedule engine's plain sentence, or a worded message — never a raw error.
      return { n, schedule: null, error: e instanceof EmiScheduleError ? e.message : tx('preview.failed') };
    }
  }, [s, today, tx]);

  const bucketOptions: EmiAllocationBucket[] = ['FEES', 'INTEREST', 'PRINCIPAL'];
  return (
    <div className="space-y-6" data-testid="emi-scheme-section">
      <p className="text-sm text-muted">{t('intro')}</p>
      <section className={section} aria-labelledby="emi-h-rate">
        <h4 id="emi-h-rate" className="text-sm font-semibold">{t('groups.rate')}</h4>
        <p className="text-xs text-muted">{t('methodNote')}</p>
        {text('rate')}
        {choice('rateBasis', ['REDUCING_PER_ANNUM', 'REDUCING_PER_MONTH'])}
        <div className="grid gap-4 sm:grid-cols-2">{text('tenureMin', true)}{text('tenureMax', true)}</div>
        <div className="grid gap-4 sm:grid-cols-2">{text('minAmount')}{text('maxAmount')}</div>
      </section>
      <section className={section} aria-labelledby="emi-h-dates">
        <h4 id="emi-h-dates" className="text-sm font-semibold">{t('groups.dates')}</h4>
        {choice('emiDay', ['SAME_DAY_AS_DISBURSAL', 'FIXED_DAY_OF_MONTH'])}
        {vis.emiDayOfMonth && text('emiDayOfMonth', true)}
        {choice('firstEmi', ['ONE_MONTH_AFTER', 'NEXT_EMI_DAY_AFTER_MIN_GAP'])}
        {vis.firstEmiDays && text('firstEmiDays', true)}
        {choice('brokenPeriod', ['NONE', 'ADD_TO_FIRST_EMI', 'DEDUCT_FROM_DISBURSAL'])}
        {vis.brokenPeriodDailyRate && choice('brokenPeriodDailyRate', ['ANNUAL_DIV_365', 'MONTHLY_DIV_30'])}
      </section>
      <section className={section} aria-labelledby="emi-h-rounding">
        <h4 id="emi-h-rounding" className="text-sm font-semibold">{t('groups.rounding')}</h4>
        {choice('roundingMode', ['PAISA', 'RUPEE', 'RUPEE_UP'])}
        {vis.roundingTieBreak && choice('roundingTieBreak', ['HALF_UP', 'HALF_EVEN'])}
        {choice('residualOn', ['LAST_INSTALMENT', 'FIRST_INSTALMENT'])}
      </section>
      <section className={section} aria-labelledby="emi-h-charges">
        <h4 id="emi-h-charges" className="text-sm font-semibold">{t('groups.charges')}</h4>
        {choice('lateCharge', ['NONE', 'FIXED_PER_INSTALMENT', 'PERCENT_PER_MONTH_ON_OVERDUE'])}
        {vis.lateAmount && text('lateAmount')}
        {vis.lateRate && text('lateRate')}
        {vis.lateGraceDays && text('lateGraceDays', true)}
        {choice('bounceCharge', ['NONE', 'FIXED'])}
        {vis.bounceAmount && text('bounceAmount')}
      </section>
      <section className={section} aria-labelledby="emi-h-foreclosure">
        <h4 id="emi-h-foreclosure" className="text-sm font-semibold">{t('groups.foreclosure')}</h4>
        {text('foreclosureAfter', true)}
        {choice('foreclosureCharge', ['NONE', 'PERCENT_OF_OUTSTANDING', 'FIXED'])}
        {vis.foreclosureRate && text('foreclosureRate')}
        {vis.foreclosureAmount && text('foreclosureAmount')}
        {choice('foreclosureInterest', ['TO_FORECLOSURE_DATE', 'TO_NEXT_EMI_DATE'])}
      </section>
      <section className={section} aria-labelledby="emi-h-allocation">
        <h4 id="emi-h-allocation" className="text-sm font-semibold">{t('fields.allocation')}</h4>
        <p className="text-xs text-muted" id="emi-allocation-hint">{t('hints.allocation')}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          {s.allocation.map((v, i) => (
            <Field key={i} label={t('allocationPosition', { n: i + 1 })} htmlFor={`emi-allocation-${i}`}>
              <Select id={`emi-allocation-${i}`} value={v} aria-describedby="emi-allocation-hint"
                onChange={(e) => { const next = [...s.allocation] as EmiEditorState['allocation']; next[i] = e.target.value as EmiAllocationBucket | ''; set('allocation', next); }}>
                <option value="">{t('choose')}</option>
                {bucketOptions.map((b) => <option key={b} value={b}>{tx(`buckets.${b}`)}</option>)}
              </Select>
            </Field>
          ))}
        </div>
        {errors.allocation && <p role="alert" className="text-xs text-danger">{errors.allocation}</p>}
      </section>
      <section className={section} aria-labelledby="emi-h-preview" aria-live="polite">
        <h4 id="emi-h-preview" className="text-sm font-semibold">{t('preview.title')}</h4>
        {!preview ? (
          <p className="text-sm text-muted">{t('preview.incomplete')}</p>
        ) : preview.error ? (
          <p className="text-sm text-danger">{preview.error}</p>
        ) : (
          <div className="space-y-2 text-sm">
            <p>{t('preview.summary', { amount: formatINR(SAMPLE_PAISE), months: preview.n, emi: formatINR(preview.schedule!.emiPaise), interest: formatINR(preview.schedule!.totalInterestPaise) })}</p>
            <ul className="list-disc space-y-1 pl-5 text-xs text-muted">{preview.schedule!.lines.map((l) => <li key={l}>{l}</li>)}</ul>
            <p className="text-xs text-muted">{t('preview.sampleNote')}</p>
          </div>
        )}
      </section>
    </div>
  );
}
