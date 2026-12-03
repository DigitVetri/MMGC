// Shared fast-check generators for the interest / servicing engine property tests (outside src: test-only code).
import fc from 'fast-check';
import { dayNo, isoOf } from '../src/interest-math';
import { ROUNDING_MODES } from '../src/money';
import {
  ANNUAL_TO_DAILY, DAY_COUNT_RULES, FIRST_STUB_CYCLES, MONTHLY_TO_DAILY, MONTH_COUNTING_RULES, PART_MONTH_APPLIES_ON, PART_MONTH_CHARGES,
  PENAL_BASES, PENAL_FROM, PENAL_START_RULES, ROUNDING_SCOPES, ROUNDING_TIE_BREAKS, monthCountingApplies, schemeConfigV2Schema, type SchemeConfigV2,
} from '../src/scheme-v2';

export const START_MIN = dayNo('2024-01-01');
export const START_MAX = dayNo('2030-12-31');
export const arbStart = fc.integer({ min: START_MIN, max: START_MAX }).map(isoOf);
export const arbPrincipal = fc.bigInt({ min: 1n, max: 10_000_000_000n }); // up to ₹10 crore
export const arbDays = fc.integer({ min: 0, max: 800 });

/** Any valid scheme v2 money configuration (conditional fields filled exactly where the schema requires them). */
export const arbConfig: fc.Arbitrary<SchemeConfigV2> = fc
  .record({
    monthly: fc.boolean(),
    dayCount: fc.constantFrom(...DAY_COUNT_RULES),
    monthlyToDaily: fc.constantFrom(...MONTHLY_TO_DAILY),
    annualToDaily: fc.constantFrom(...ANNUAL_TO_DAILY),
    rateBps: fc.integer({ min: 1, max: 5_000 }),
    minimumDays: fc.integer({ min: 0, max: 60 }),
    graceDays: fc.integer({ min: 0, max: 30 }),
    penalRateBps: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 500 })),
    penalBasis: fc.constantFrom(...PENAL_BASES),
    penalStart: fc.constantFrom(...PENAL_START_RULES),
    penalFrom: fc.constantFrom(...PENAL_FROM),
    partMonth: fc.option(fc.integer({ min: 1, max: 31 }), { nil: null }),
    partMonthCharge: fc.constantFrom(...PART_MONTH_CHARGES),
    partMonthAppliesOn: fc.constantFrom(...PART_MONTH_APPLIES_ON),
    monthCounting: fc.constantFrom(...MONTH_COUNTING_RULES),
    due: fc.oneof(
      fc.integer({ min: 1, max: 120 }).map((days) => ({ kind: 'DAYS' as const, days })),
      fc.constant({ kind: 'MONTHLY_ON_LOAN_DAY' as const }),
      fc.constant({ kind: 'CALENDAR_MONTH_END' as const }),
    ),
    firstStubCycle: fc.constantFrom(...FIRST_STUB_CYCLES),
    roundingMode: fc.constantFrom(...ROUNDING_MODES),
    tie: fc.constantFrom(...ROUNDING_TIE_BREAKS),
    applies: fc.constantFrom(...ROUNDING_SCOPES),
    tenureMonths: fc.boolean(),
    tenureCount: fc.integer({ min: 1, max: 24 }),
  })
  .map((r) => {
    const penal = r.penalRateBps > 0;
    const partMonth = r.monthly && r.partMonth !== null;
    const conv = r.monthly ? r.monthlyToDaily : null;
    const base = {
      schemaVersion: 2 as const, interestBasis: r.monthly ? 'MONTHLY_RATE' as const : 'ANNUAL_RATE' as const, rateBps: r.rateBps, dayCount: r.dayCount,
      monthlyToDaily: conv, annualToDaily: r.monthly ? null : r.annualToDaily, minimumDays: r.minimumDays,
      graceDays: r.graceDays, penalRateBps: r.penalRateBps, penalBasis: penal ? r.penalBasis : null, penalStart: penal ? r.penalStart : null,
      penalFrom: penal ? r.penalFrom : null, partMonthAsFull: partMonth ? { thresholdDays: r.partMonth! } : null,
      partMonthCharge: partMonth && conv !== 'CALENDAR_MONTH_THEN_DAILY' ? r.partMonthCharge : null,
      partMonthAppliesOn: partMonth ? r.partMonthAppliesOn : null,
      monthCounting: null as SchemeConfigV2['monthCounting'], interestDueCycle: r.due,
      firstStubCycle: r.due.kind === 'CALENDAR_MONTH_END' ? r.firstStubCycle : null, roundingMode: r.roundingMode,
      roundingTieBreak: r.roundingMode === 'RUPEE_UP' ? null : r.tie, roundingApplies: r.applies,
      allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'] as SchemeConfigV2['allocationOrder'], loanPerGramPaise: { '916': '500000' }, maxLtvBps: 7500,
      tenure: r.tenureMonths ? { unit: 'MONTHS' as const, count: r.tenureCount } : { unit: 'DAYS' as const, count: r.tenureCount * 30 },
      minAmountPaise: null, maxAmountPaise: null, emiMethod: null,
    };
    if (monthCountingApplies(base)) base.monthCounting = r.due.kind === 'MONTHLY_ON_LOAN_DAY' ? 'CALENDAR_FROM_LOAN_DATE' : r.monthCounting;
    return schemeConfigV2Schema.parse(base);
  });

