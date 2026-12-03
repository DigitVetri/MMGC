// Owner: 3a track A. The scheme editor's form state and how it becomes a scheme config v2 (pure, unit-tested).
// Every money-changing choice starts empty ('') — nothing is preselected — and must be chosen before saving.
import {
  MMGC_STANDARD_SCHEME_CHOICES, monthCountingApplies, parsePercentToBps, parseRupees, schemeConfigV2For,
  type AllocationBucket, type AnnualToDaily, type DayCountRule, type FirstStubCycle, type InterestBasis, type PartMonthAppliesOn,
  type PartMonthAfterByDaysRule, type PartMonthCharge, type InterestDueCycleKind, type LoanType, type MonthCountingRule,
  type MonthlyToDaily, type PenalBasis, type PenalFrom, type PenalStartRule, type RoundingMode, type RoundingScope, type RoundingTieBreak,
  type SchemeConfigV2, type SchemeConfigV2Field, type StoredSchemeConfig, type TenureUnit,
} from '@mmgc/domain';

type Choice<T extends string> = '' | T;

export interface EditorState {
  interestBasis: Choice<InterestBasis>;
  rate: string;
  dayCount: Choice<DayCountRule>;
  monthlyToDaily: Choice<MonthlyToDaily>;
  annualToDaily: Choice<AnnualToDaily>;
  partMonth: Choice<'OFF' | 'ON'>;
  partMonthDays: string;
  partMonthCharge: Choice<PartMonthCharge>;
  partMonthAppliesOn: Choice<PartMonthAppliesOn>;
  /** Money review I-2 (TBC with MMGC; 2 Dec): only for a part month counted as ONE month on every settlement. */
  partMonthAfterByDays: Choice<PartMonthAfterByDaysRule>;
  monthCounting: Choice<MonthCountingRule>;
  minimumDays: string;
  graceDays: string;
  penalRate: string;
  penalBasis: Choice<PenalBasis>;
  penalStart: Choice<PenalStartRule>;
  penalFrom: Choice<PenalFrom>;
  dueKind: Choice<InterestDueCycleKind>;
  dueDays: string;
  firstStubCycle: Choice<FirstStubCycle>;
  roundingMode: Choice<RoundingMode>;
  roundingTieBreak: Choice<RoundingTieBreak>;
  roundingApplies: Choice<RoundingScope>;
  allocation: [Choice<AllocationBucket>, Choice<AllocationBucket>, Choice<AllocationBucket>];
  tenureUnit: Choice<TenureUnit>;
  tenureCount: string;
  maxLtv: string;
  /** Loan per gram by purity ("916" → "6,500" rupees as typed). */
  lpg: Record<string, string>;
  minAmount: string;
  maxAmount: string;
  emiMethod: Choice<'FLAT' | 'REDUCING'>;
}

/**
 * Provisional answers 3.1–3.6 and 1.1 (the product owner's, 1 Dec 2026 — waiting for MMGC's confirmation): the provisional
 * standard interest choices, applied only when the MD presses "Use the provisional standard" (never preselected). Penal from the end of the grace days; a month = a calendar month from the loan
 * date; interest due on the loan day each month; rounding once on the total; an exact half to even; payments go to
 * interest, then penal, then principal. 3.3 (29th–31st → the shorter month's last day), 3.7 and 3.8 are built in; the
 * rate, penal rate, grace days, minimum days, rounding mode and 3.9's post-tenure rate stay the MD's to enter.
 */
export const MMGC_STANDARD_PRESET = {
  penalFrom: MMGC_STANDARD_SCHEME_CHOICES.penalFrom,
  monthCounting: MMGC_STANDARD_SCHEME_CHOICES.monthCounting,
  dueKind: MMGC_STANDARD_SCHEME_CHOICES.interestDueCycle.kind,
  roundingApplies: MMGC_STANDARD_SCHEME_CHOICES.roundingApplies,
  roundingTieBreak: MMGC_STANDARD_SCHEME_CHOICES.roundingTieBreak,
  allocation: MMGC_STANDARD_SCHEME_CHOICES.allocationOrder,
} as const satisfies Partial<EditorState>;

/** The state with the provisional standard choices filled in (everything else kept as the MD left it). */
export const withMmgcStandard = (s: EditorState): EditorState => ({ ...s, ...MMGC_STANDARD_PRESET, allocation: [...MMGC_STANDARD_PRESET.allocation] });

export const EMPTY_STATE: EditorState = {
  interestBasis: '', rate: '', dayCount: '', monthlyToDaily: '', annualToDaily: '', partMonth: '', partMonthDays: '', partMonthCharge: '',
  partMonthAppliesOn: '', partMonthAfterByDays: '', monthCounting: '', minimumDays: '', graceDays: '', penalRate: '', penalBasis: '', penalStart: '', penalFrom: '',
  dueKind: '', dueDays: '', firstStubCycle: '',
  roundingMode: '', roundingTieBreak: '', roundingApplies: '', allocation: ['', '', ''], tenureUnit: '', tenureCount: '',
  maxLtv: '', lpg: {}, minAmount: '', maxAmount: '', emiMethod: '',
};

const pctText = (bps: number) => {
  const whole = Math.trunc(bps / 100);
  const frac = bps % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, '0').replace(/0$/, '')}`;
};
const rupeesText = (paise: string) => {
  const p = BigInt(paise);
  const r = p / 100n;
  const f = p % 100n;
  return f === 0n ? r.toString() : `${r}.${f.toString().padStart(2, '0')}`;
};

/**
 * The form for a saved version. Rules the v1 → v2 upgrade had to assume are left empty, so the MD must choose them.
 */
export function stateFromStored(stored: StoredSchemeConfig): EditorState {
  const c = stored.config;
  const assumed = new Set<SchemeConfigV2Field>(stored.assumed);
  const keep = <T extends string>(field: SchemeConfigV2Field, v: T | null): Choice<T> => (assumed.has(field) || v === null ? '' : v);
  const due = assumed.has('interestDueCycle') ? null : c.interestDueCycle;
  return {
    interestBasis: c.interestBasis,
    rate: pctText(c.rateBps),
    dayCount: keep('dayCount', c.dayCount),
    monthlyToDaily: keep('monthlyToDaily', c.monthlyToDaily),
    annualToDaily: keep('annualToDaily', c.annualToDaily),
    partMonth: c.interestBasis === 'MONTHLY_RATE' ? (c.partMonthAsFull ? 'ON' : 'OFF') : '',
    partMonthDays: c.partMonthAsFull ? String(c.partMonthAsFull.thresholdDays) : '',
    partMonthCharge: keep('partMonthCharge', c.partMonthCharge),
    partMonthAppliesOn: keep('partMonthAppliesOn', c.partMonthAppliesOn),
    // Missing on a version saved before 2 Dec (missingSchemeRules): left empty, so the MD must choose it.
    partMonthAfterByDays: keep('partMonthAfterByDays', c.partMonthAfterByDays),
    monthCounting: keep('monthCounting', c.monthCounting),
    minimumDays: String(c.minimumDays),
    graceDays: String(c.graceDays),
    penalRate: pctText(c.penalRateBps),
    penalBasis: keep('penalBasis', c.penalBasis),
    penalStart: keep('penalStart', c.penalStart),
    penalFrom: keep('penalFrom', c.penalFrom),
    dueKind: due?.kind ?? '',
    dueDays: due?.kind === 'DAYS' ? String(due.days) : '',
    firstStubCycle: keep('firstStubCycle', c.firstStubCycle),
    roundingMode: c.roundingMode,
    roundingTieBreak: keep('roundingTieBreak', c.roundingTieBreak),
    roundingApplies: keep('roundingApplies', c.roundingApplies),
    allocation: assumed.has('allocationOrder') ? ['', '', ''] : [c.allocationOrder[0]!, c.allocationOrder[1]!, c.allocationOrder[2]!],
    tenureUnit: c.tenure.unit,
    tenureCount: String(c.tenure.count),
    maxLtv: c.maxLtvBps === null ? '' : pctText(c.maxLtvBps),
    lpg: Object.fromEntries(Object.entries(c.loanPerGramPaise).map(([k, v]) => [k, rupeesText(v)])),
    minAmount: c.minAmountPaise === null ? '' : rupeesText(c.minAmountPaise),
    maxAmount: c.maxAmountPaise === null ? '' : rupeesText(c.maxAmountPaise),
    emiMethod: c.emiMethod ?? '',
  };
}

/** Which conditional fields are on screen for this state. */
export function visibleFields(s: EditorState) {
  const monthly = s.interestBasis === 'MONTHLY_RATE';
  let penalBps = 0;
  try { penalBps = s.penalRate.trim() ? parsePercentToBps(s.penalRate) : 0; } catch { penalBps = 0; }
  const needsMonths = monthCountingApplies({
    monthlyToDaily: monthly && s.monthlyToDaily ? s.monthlyToDaily : null,
    partMonthAsFull: monthly && s.partMonth === 'ON' ? { thresholdDays: 1 } : null,
    tenure: { unit: s.tenureUnit === 'MONTHS' ? 'MONTHS' : 'DAYS', count: 1 },
    interestDueCycle: s.dueKind === 'MONTHLY_ON_LOAN_DAY' ? { kind: 'MONTHLY_ON_LOAN_DAY' } : { kind: 'CALENDAR_MONTH_END' },
  });
  return {
    monthlyToDaily: monthly,
    annualToDaily: s.interestBasis === 'ANNUAL_RATE',
    partMonth: monthly,
    partMonthDays: monthly && s.partMonth === 'ON',
    partMonthAppliesOn: monthly && s.partMonth === 'ON',
    /** Only day-based conversions: under calendar months a whole month already costs the monthly rate. */
    partMonthCharge: monthly && s.partMonth === 'ON' && s.monthlyToDaily !== 'CALENDAR_MONTH_THEN_DAILY',
    /**
     * Money review I-2: a part month counted as ONE month at the monthly rate (on every settlement or only at closing —
     * review C1) — how it is charged after an earlier payment charged some of its days by day (needsPartMonthAfterByDays;
     * required, no default).
     */
    partMonthAfterByDays: monthly && s.partMonth === 'ON' && s.monthlyToDaily !== 'CALENDAR_MONTH_THEN_DAILY'
      && s.partMonthCharge === 'ONE_MONTH_AT_MONTHLY_RATE',
    firstStubCycle: s.dueKind === 'CALENDAR_MONTH_END',
    /** Rounding each day to a rupee makes small loans pay much more — shown as a warning, not refused. */
    perDayRupeeWarning: s.roundingApplies === 'PER_DAY' && (s.roundingMode === 'RUPEE' || s.roundingMode === 'RUPEE_UP'),
    monthCounting: needsMonths,
    penal: penalBps > 0,
    dueDays: s.dueKind === 'DAYS',
    roundingTieBreak: s.roundingMode === 'PAISA' || s.roundingMode === 'RUPEE',
  };
}

/** Error codes the component translates (schemes.required.<code>, schemes.invalid.<code>). Keys are editor field names. */
export type EditorErrors = Record<string, { code: string } | { message: string }>;

/** Server / schema issue path → the editor field that shows it. */
export function editorFieldOf(path: string): string {
  const exact: Record<string, string> = {
    rateBps: 'rate', penalRateBps: 'penalRate', maxLtvBps: 'maxLtv', minAmountPaise: 'minAmount', maxAmountPaise: 'maxAmount',
    interestDueCycle: 'dueKind', 'interestDueCycle.days': 'dueDays', 'interestDueCycle.kind': 'dueKind', tenure: 'tenureCount',
    'tenure.count': 'tenureCount', 'tenure.unit': 'tenureUnit', partMonthAsFull: 'partMonth', 'partMonthAsFull.thresholdDays': 'partMonthDays',
  };
  if (exact[path]) return exact[path]!;
  if (path.startsWith('allocationOrder')) return 'allocation';
  return path;
}

export interface BuildResult {
  /** The validated config (schema output) — only when there are no errors. */
  config: SchemeConfigV2 | null;
  errors: EditorErrors;
}

/** Turns the form into a scheme config v2: every visible choice must be made; then the domain schema has the last word. */
export function buildConfig(s: EditorState, loanType: LoanType, purities: readonly { ppt: number }[]): BuildResult {
  const errors: EditorErrors = {};
  const v = visibleFields(s);
  const need = (field: string, value: string) => {
    if (!value.trim()) errors[field] = { code: field };
  };
  const whole = (field: string, value: string): number => {
    if (!value.trim()) { errors[field] = { code: field }; return 0; }
    if (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(Number(value.trim()))) { errors[field] = { code: 'wholeNumber' }; return 0; }
    return Number(value.trim());
  };
  const percent = (field: string, value: string): number => {
    if (!value.trim()) { errors[field] = { code: field }; return 0; }
    try { return parsePercentToBps(value); } catch (e) { errors[field] = { message: (e as Error).message }; return 0; }
  };
  const rupees = (field: string, value: string): string | null => {
    if (!value.trim()) return null;
    try { return parseRupees(value).toString(); } catch (e) { errors[field] = { message: (e as Error).message }; return null; }
  };

  need('interestBasis', s.interestBasis);
  const rateBps = percent('rate', s.rate);
  need('dayCount', s.dayCount);
  if (v.monthlyToDaily) need('monthlyToDaily', s.monthlyToDaily);
  if (v.annualToDaily) need('annualToDaily', s.annualToDaily);
  if (v.partMonth) need('partMonth', s.partMonth);
  const partDays = v.partMonthDays ? whole('partMonthDays', s.partMonthDays) : 0;
  if (v.partMonthAppliesOn) need('partMonthAppliesOn', s.partMonthAppliesOn);
  if (v.partMonthCharge) need('partMonthCharge', s.partMonthCharge);
  if (v.partMonthAfterByDays) need('partMonthAfterByDays', s.partMonthAfterByDays);
  if (v.monthCounting) need('monthCounting', s.monthCounting);
  const minimumDays = whole('minimumDays', s.minimumDays);
  const graceDays = whole('graceDays', s.graceDays);
  const penalRateBps = percent('penalRate', s.penalRate);
  if (v.penal) {
    need('penalBasis', s.penalBasis);
    need('penalStart', s.penalStart);
    need('penalFrom', s.penalFrom);
  }
  need('dueKind', s.dueKind);
  const dueDays = v.dueDays ? whole('dueDays', s.dueDays) : 0;
  if (v.firstStubCycle) need('firstStubCycle', s.firstStubCycle);
  need('roundingMode', s.roundingMode);
  if (v.roundingTieBreak) need('roundingTieBreak', s.roundingTieBreak);
  need('roundingApplies', s.roundingApplies);
  if (s.allocation.some((b) => !b)) errors.allocation = { code: 'allocation' };
  else if (new Set(s.allocation).size !== 3) errors.allocation = { code: 'allocationTwice' };
  need('tenureUnit', s.tenureUnit);
  const tenureCount = whole('tenureCount', s.tenureCount);
  const gold = loanType === 'GOLD';
  const maxLtvBps = gold ? percent('maxLtv', s.maxLtv) : null;
  const loanPerGramPaise: Record<string, string> = {};
  if (gold) {
    for (const p of purities) {
      const r = rupees(`loanPerGramPaise.${p.ppt}`, s.lpg[String(p.ppt)] ?? '');
      if (r !== null) loanPerGramPaise[String(p.ppt)] = r;
    }
  } else {
    need('emiMethod', s.emiMethod);
  }
  const minAmountPaise = rupees('minAmount', s.minAmount);
  const maxAmountPaise = rupees('maxAmount', s.maxAmount);
  if (Object.keys(errors).length) return { config: null, errors };

  const raw = {
    schemaVersion: 2,
    interestBasis: s.interestBasis,
    rateBps,
    dayCount: s.dayCount,
    monthlyToDaily: v.monthlyToDaily ? s.monthlyToDaily : null,
    annualToDaily: v.annualToDaily ? s.annualToDaily : null,
    minimumDays,
    graceDays,
    penalRateBps,
    penalBasis: v.penal ? s.penalBasis : null,
    penalStart: v.penal ? s.penalStart : null,
    penalFrom: v.penal ? s.penalFrom : null,
    partMonthAsFull: v.partMonthDays ? { thresholdDays: partDays } : null,
    partMonthCharge: v.partMonthCharge ? s.partMonthCharge : null,
    partMonthAppliesOn: v.partMonthAppliesOn ? s.partMonthAppliesOn : null,
    partMonthAfterByDays: v.partMonthAfterByDays ? s.partMonthAfterByDays : null,
    monthCounting: v.monthCounting ? s.monthCounting : null,
    interestDueCycle: s.dueKind === 'DAYS' ? { kind: 'DAYS', days: dueDays } : { kind: s.dueKind },
    firstStubCycle: v.firstStubCycle ? s.firstStubCycle : null,
    roundingMode: s.roundingMode,
    roundingTieBreak: v.roundingTieBreak ? s.roundingTieBreak : null,
    roundingApplies: s.roundingApplies,
    allocationOrder: s.allocation,
    loanPerGramPaise,
    maxLtvBps,
    tenure: { unit: s.tenureUnit, count: tenureCount },
    minAmountPaise,
    maxAmountPaise,
    emiMethod: gold ? null : s.emiMethod,
  };
  const r = schemeConfigV2For(loanType).safeParse(raw);
  if (r.success) return { config: r.data, errors: {} };
  for (const issue of r.error.issues) {
    const field = editorFieldOf(issue.path.join('.'));
    errors[field] ??= { message: issue.message };
  }
  return { config: null, errors };
}
