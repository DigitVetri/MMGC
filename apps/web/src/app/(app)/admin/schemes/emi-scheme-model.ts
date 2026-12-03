// Owner: 3b track E. The scheme editor's EMI section (non-gold schemes): form state and how it becomes the engine's EMI
// config (schemaVersion 3, kind EMI — emiSchemeConfigSchema). Pure and unit-tested. Every EMI choice starts empty ('') —
// nothing is preselected — and must be chosen before saving (answers 1.9 / 1.10 are TBC: every rule is the MD's).
import {
  EMI_ALLOCATION_BUCKETS, emiSchemeConfigSchema, parsePercentToBps, parseRupees, type EmiAllocationBucket, type EmiSchemeConfig,
} from '@mmgc/domain';

type Choice<T extends string> = '' | T;
type C = EmiSchemeConfig;

export interface EmiEditorState {
  rate: string;
  rateBasis: Choice<C['rateBasis']>;
  tenureMin: string;
  tenureMax: string;
  emiDay: Choice<C['emiDay']['kind']>;
  emiDayOfMonth: string;
  firstEmi: Choice<C['firstEmi']['kind']>;
  firstEmiDays: string;
  brokenPeriod: Choice<C['brokenPeriodInterest']['kind']>;
  brokenPeriodDailyRate: Choice<'ANNUAL_DIV_365' | 'MONTHLY_DIV_30'>;
  roundingMode: Choice<C['rounding']['mode']>;
  roundingTieBreak: Choice<'HALF_UP' | 'HALF_EVEN'>;
  residualOn: Choice<C['rounding']['residualOn']>;
  lateCharge: Choice<C['lateCharge']['kind']>;
  lateAmount: string;
  lateRate: string;
  lateGraceDays: string;
  bounceCharge: Choice<C['bounceCharge']['kind']>;
  bounceAmount: string;
  foreclosureAfter: string;
  foreclosureCharge: Choice<C['foreclosure']['charge']['kind']>;
  foreclosureRate: string;
  foreclosureAmount: string;
  foreclosureInterest: Choice<C['foreclosure']['interest']>;
  allocation: [Choice<EmiAllocationBucket>, Choice<EmiAllocationBucket>, Choice<EmiAllocationBucket>];
  minAmount: string;
  maxAmount: string;
}

export const EMPTY_EMI_STATE: EmiEditorState = {
  rate: '', rateBasis: '', tenureMin: '', tenureMax: '', emiDay: '', emiDayOfMonth: '', firstEmi: '', firstEmiDays: '', brokenPeriod: '',
  brokenPeriodDailyRate: '', roundingMode: '', roundingTieBreak: '', residualOn: '', lateCharge: '', lateAmount: '', lateRate: '', lateGraceDays: '',
  bounceCharge: '', bounceAmount: '', foreclosureAfter: '', foreclosureCharge: '', foreclosureRate: '', foreclosureAmount: '', foreclosureInterest: '',
  allocation: ['', '', ''], minAmount: '', maxAmount: '',
};

/** Paise → the editor's rupee text, bigint only (final review m-A1: never a float on money): "123450" → "1234.5". */
export function rupeesText(p: string | null): string {
  if (p === null) return '';
  const b = BigInt(p);
  const a = b < 0n ? -b : b;
  const r = a % 100n;
  const text = `${a / 100n}${r === 0n ? '' : `.${String(r).padStart(2, '0').replace(/0$/, '')}`}`;
  return b < 0n ? `-${text}` : text;
}
const rupees = rupeesText;
const pct = (bps: number) => (bps / 100).toString();

/** The editor state of a saved EMI config (an edit starts from the latest version). */
export function emiStateFromConfig(c: EmiSchemeConfig): EmiEditorState {
  return {
    rate: pct(c.rateBps), rateBasis: c.rateBasis, tenureMin: String(c.tenureMonths.min), tenureMax: String(c.tenureMonths.max),
    emiDay: c.emiDay.kind, emiDayOfMonth: c.emiDay.kind === 'FIXED_DAY_OF_MONTH' ? String(c.emiDay.day) : '',
    firstEmi: c.firstEmi.kind, firstEmiDays: c.firstEmi.kind === 'NEXT_EMI_DAY_AFTER_MIN_GAP' ? String(c.firstEmi.days) : '',
    brokenPeriod: c.brokenPeriodInterest.kind, brokenPeriodDailyRate: c.brokenPeriodInterest.kind === 'NONE' ? '' : c.brokenPeriodInterest.dailyRate,
    roundingMode: c.rounding.mode, roundingTieBreak: c.rounding.tieBreak ?? '', residualOn: c.rounding.residualOn,
    lateCharge: c.lateCharge.kind, lateAmount: c.lateCharge.kind === 'FIXED_PER_INSTALMENT' ? rupees(c.lateCharge.paise) : '',
    lateRate: c.lateCharge.kind === 'PERCENT_PER_MONTH_ON_OVERDUE' ? pct(c.lateCharge.bps) : '',
    lateGraceDays: c.lateCharge.kind === 'NONE' ? '' : String(c.lateCharge.graceDays),
    bounceCharge: c.bounceCharge.kind, bounceAmount: c.bounceCharge.kind === 'FIXED' ? rupees(c.bounceCharge.paise) : '',
    foreclosureAfter: String(c.foreclosure.allowedAfterInstalments), foreclosureCharge: c.foreclosure.charge.kind,
    foreclosureRate: c.foreclosure.charge.kind === 'PERCENT_OF_OUTSTANDING' ? pct(c.foreclosure.charge.bps) : '',
    foreclosureAmount: c.foreclosure.charge.kind === 'FIXED' ? rupees(c.foreclosure.charge.paise) : '',
    foreclosureInterest: c.foreclosure.interest, allocation: [...c.allocationOrder] as EmiEditorState['allocation'],
    minAmount: rupees(c.minAmountPaise), maxAmount: rupees(c.maxAmountPaise),
  };
}

/** Which follow-up fields show for the current choices. */
export function emiVisibleFields(s: EmiEditorState) {
  return {
    emiDayOfMonth: s.emiDay === 'FIXED_DAY_OF_MONTH',
    firstEmiDays: s.firstEmi === 'NEXT_EMI_DAY_AFTER_MIN_GAP',
    brokenPeriodDailyRate: s.brokenPeriod === 'ADD_TO_FIRST_EMI' || s.brokenPeriod === 'DEDUCT_FROM_DISBURSAL',
    roundingTieBreak: s.roundingMode === 'PAISA' || s.roundingMode === 'RUPEE',
    lateAmount: s.lateCharge === 'FIXED_PER_INSTALMENT',
    lateRate: s.lateCharge === 'PERCENT_PER_MONTH_ON_OVERDUE',
    lateGraceDays: s.lateCharge === 'FIXED_PER_INSTALMENT' || s.lateCharge === 'PERCENT_PER_MONTH_ON_OVERDUE',
    bounceAmount: s.bounceCharge === 'FIXED',
    foreclosureRate: s.foreclosureCharge === 'PERCENT_OF_OUTSTANDING',
    foreclosureAmount: s.foreclosureCharge === 'FIXED',
  };
}

/** Field key → an error: `code` = a message key under emi.scheme.errors, else a message from the schema. */
export type EmiEditorErrors = Record<string, { code: string; params?: Record<string, number> } | { message: string }>;

/** A server / schema error path → the editor field it belongs to. */
export function emiEditorFieldOf(path: string): string {
  const map: Record<string, string> = {
    rateBps: 'rate', 'tenureMonths.min': 'tenureMin', 'tenureMonths.max': 'tenureMax', tenureMonths: 'tenureMax', 'emiDay.day': 'emiDayOfMonth', emiDay: 'emiDay',
    'firstEmi.days': 'firstEmiDays', firstEmi: 'firstEmi', brokenPeriodInterest: 'brokenPeriod', 'brokenPeriodInterest.dailyRate': 'brokenPeriodDailyRate',
    'rounding.mode': 'roundingMode', 'rounding.tieBreak': 'roundingTieBreak', rounding: 'roundingTieBreak', 'rounding.residualOn': 'residualOn',
    lateCharge: 'lateCharge', 'lateCharge.paise': 'lateAmount', 'lateCharge.bps': 'lateRate', 'lateCharge.graceDays': 'lateGraceDays',
    bounceCharge: 'bounceCharge', 'bounceCharge.paise': 'bounceAmount', 'foreclosure.allowedAfterInstalments': 'foreclosureAfter',
    'foreclosure.charge': 'foreclosureCharge', 'foreclosure.charge.bps': 'foreclosureRate', 'foreclosure.charge.paise': 'foreclosureAmount',
    'foreclosure.interest': 'foreclosureInterest', allocationOrder: 'allocation', minAmountPaise: 'minAmount', maxAmountPaise: 'maxAmount',
  };
  return map[path] ?? path;
}

export interface EmiBuildResult {
  config: EmiSchemeConfig | null;
  errors: EmiEditorErrors;
}

/** The EMI config of the state, or the fields still to fix (nothing is defaulted). */
export function buildEmiConfig(s: EmiEditorState): EmiBuildResult {
  const errors: EmiEditorErrors = {};
  const need = (k: keyof EmiEditorState, v: string) => { if (v === '') errors[k] = { code: 'choose' }; };
  const int = (k: keyof EmiEditorState, v: string, min: number, max: number): number | null => {
    if (v.trim() === '') { errors[k] = { code: 'enter' }; return null; }
    if (!/^\d+$/.test(v.trim()) || Number(v) < min || Number(v) > max) { errors[k] = { code: 'range', params: { min, max } }; return null; } // P-M16: worded by i18n
    return Number(v);
  };
  const bps = (k: keyof EmiEditorState, v: string): number | null => {
    try {
      const b = parsePercentToBps(v);
      if (b <= 0) { errors[k] = { code: 'positive' }; return null; }
      return b;
    } catch (e) { errors[k] = { message: (e as Error).message }; return null; }
  };
  const paise = (k: keyof EmiEditorState, v: string, optional = false): string | null => {
    if (optional && v.trim() === '') return null;
    try {
      const p = parseRupees(v);
      if (p <= 0n) { errors[k] = { code: 'positive' }; return null; }
      return p.toString();
    } catch (e) { errors[k] = { message: (e as Error).message }; return null; }
  };
  const vis = emiVisibleFields(s);
  const rateBps = bps('rate', s.rate);
  for (const k of ['rateBasis', 'emiDay', 'firstEmi', 'brokenPeriod', 'roundingMode', 'residualOn', 'lateCharge', 'bounceCharge', 'foreclosureCharge', 'foreclosureInterest'] as const) need(k, s[k]);
  const tenureMin = int('tenureMin', s.tenureMin, 1, 360);
  const tenureMax = int('tenureMax', s.tenureMax, 1, 360);
  const day = vis.emiDayOfMonth ? int('emiDayOfMonth', s.emiDayOfMonth, 1, 28) : null;
  const firstDays = vis.firstEmiDays ? int('firstEmiDays', s.firstEmiDays, 1, 62) : null;
  if (vis.brokenPeriodDailyRate) need('brokenPeriodDailyRate', s.brokenPeriodDailyRate);
  if (vis.roundingTieBreak) need('roundingTieBreak', s.roundingTieBreak);
  const lateAmount = vis.lateAmount ? paise('lateAmount', s.lateAmount) : null;
  const lateRate = vis.lateRate ? bps('lateRate', s.lateRate) : null;
  const grace = vis.lateGraceDays ? int('lateGraceDays', s.lateGraceDays, 0, 366) : null;
  const bounceAmount = vis.bounceAmount ? paise('bounceAmount', s.bounceAmount) : null;
  const after = int('foreclosureAfter', s.foreclosureAfter, 0, 360);
  const fcRate = vis.foreclosureRate ? bps('foreclosureRate', s.foreclosureRate) : null;
  const fcAmount = vis.foreclosureAmount ? paise('foreclosureAmount', s.foreclosureAmount) : null;
  if (s.allocation.some((a) => a === '')) errors.allocation = { code: 'allocation' };
  else if (new Set(s.allocation).size !== 3 || !s.allocation.every((a) => (EMI_ALLOCATION_BUCKETS as readonly string[]).includes(a))) errors.allocation = { code: 'allocationOnce' };
  const minAmount = paise('minAmount', s.minAmount, true);
  const maxAmount = paise('maxAmount', s.maxAmount, true);
  if (Object.keys(errors).length > 0) return { config: null, errors };

  const raw = {
    schemaVersion: 3, kind: 'EMI', method: 'REDUCING', rateBps, rateBasis: s.rateBasis, tenureMonths: { min: tenureMin, max: tenureMax },
    emiDay: s.emiDay === 'FIXED_DAY_OF_MONTH' ? { kind: s.emiDay, day } : { kind: s.emiDay },
    firstEmi: s.firstEmi === 'NEXT_EMI_DAY_AFTER_MIN_GAP' ? { kind: s.firstEmi, days: firstDays } : { kind: s.firstEmi },
    brokenPeriodInterest: s.brokenPeriod === 'NONE' ? { kind: 'NONE' } : { kind: s.brokenPeriod, dailyRate: s.brokenPeriodDailyRate },
    rounding: { mode: s.roundingMode, tieBreak: vis.roundingTieBreak ? s.roundingTieBreak : null, residualOn: s.residualOn },
    lateCharge: s.lateCharge === 'NONE' ? { kind: 'NONE' }
      : s.lateCharge === 'FIXED_PER_INSTALMENT' ? { kind: s.lateCharge, paise: lateAmount, graceDays: grace } : { kind: s.lateCharge, bps: lateRate, graceDays: grace },
    bounceCharge: s.bounceCharge === 'FIXED' ? { kind: 'FIXED', paise: bounceAmount } : { kind: 'NONE' },
    foreclosure: {
      allowedAfterInstalments: after,
      charge: s.foreclosureCharge === 'NONE' ? { kind: 'NONE' } : s.foreclosureCharge === 'FIXED' ? { kind: 'FIXED', paise: fcAmount } : { kind: s.foreclosureCharge, bps: fcRate },
      interest: s.foreclosureInterest,
    },
    allocationOrder: s.allocation, minAmountPaise: minAmount, maxAmountPaise: maxAmount,
  };
  const r = emiSchemeConfigSchema.safeParse(raw);
  if (!r.success) {
    for (const i of r.error.issues) errors[emiEditorFieldOf(i.path.join('.'))] ??= { message: i.message };
    return { config: null, errors };
  }
  return { config: r.data, errors: {} };
}
