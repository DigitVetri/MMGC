import { describe, expect, it } from 'vitest';
import { TEST_SCHEME_CONFIG_V2 } from '@mmgc/db/testing';
import {
  ALLOCATION_BUCKETS, ANNUAL_TO_DAILY, DAY_COUNT_RULES, FIRST_STUB_CYCLES, MONTH_COUNTING_RULES, MONTHLY_TO_DAILY, PART_MONTH_APPLIES_ON,
  PART_MONTH_AFTER_BY_DAYS_RULES, PART_MONTH_CHARGES, PENAL_BASES, PENAL_FROM, PENAL_START_RULES, ROUNDING_MODES, ROUNDING_SCOPES, ROUNDING_TIE_BREAKS, schemeConfigV2Schema,
  type SchemeConfigV2, tenureEndDate as domainTenureEndDate,
} from '@mmgc/domain';
import { SCHEME_RULE_WORDING, interestRateText, schemeTermsLines, tenureEndDate, tenureText, type WordedSchemeRule } from './terms';

/** A complete v2 config (every money rule chosen): track A's TEST_SCHEME_CONFIG_V2, so the shape follows the engine. */
export const TERMS: SchemeConfigV2 = schemeConfigV2Schema.parse(TEST_SCHEME_CONFIG_V2);

const v = (patch: Partial<SchemeConfigV2>): SchemeConfigV2 => schemeConfigV2Schema.parse({ ...TERMS, ...patch });

describe('scheme terms in plain words', () => {
  it('states every rule of the standard test scheme', () => {
    expect(schemeTermsLines(TERMS, { tenureEndDate: '2027-11-28' })).toMatchInlineSnapshot(`
      [
        "Interest: 3% per month, simple interest on the outstanding principal, charged for each day the loan is open.",
        "Daily interest: the monthly rate divided by 30 for each day.",
        "Days charged: the loan date is charged and the day of payment or closing is not (a loan from 1 Jan to 31 Jan is charged 30 days; a loan closed on the day it was taken, 0 days).",
        "A month of the loan runs from the loan date to the same date in the next month (or that month's last day when it has no such date).",
        "Part months: a part month is charged only for its days.",
        "Minimum interest: if the loan is closed early, interest is charged for at least 15 days.",
        "Interest falls due every month on the loan date (or that month's last day when it has no such date).",
        "Grace: 7 days after each due date.",
        "Penal interest: 2% per month on the overdue interest. It starts when interest is not paid by its due date and the 7 grace days have passed, and is then charged from the day after the grace days end.",
        "Rounding: amounts are rounded to the nearest paisa (an exact half is rounded up), once for each line of the interest breakdown (one rate over one period).",
        "Payments are applied first to interest, then to penal interest, then to principal.",
        "Tenure: 12 months, ending on 28 Nov 2027.",
        "Maximum loan-to-value: 75% of the gold's value.",
      ]
    `);
  });

  it('has a sentence for every choice of every rule (no option is left unexplained)', () => {
    const seen = new Set<string>();
    const add = (c: SchemeConfigV2) => {
      const lines = schemeTermsLines(c, { tenureEndDate: '2027-01-01' });
      for (const l of lines) {
        expect(l).not.toMatch(/undefined|null|NaN|\[object/);
        seen.add(l);
      }
      return lines.join('\n');
    };
    for (const m of MONTHLY_TO_DAILY) add(v({ monthlyToDaily: m }));
    for (const a of ANNUAL_TO_DAILY) {
      expect(add(v({ interestBasis: 'ANNUAL_RATE', rateBps: 1800, monthlyToDaily: null, annualToDaily: a }))).toMatch(/18% per year/);
    }
    for (const mc of MONTH_COUNTING_RULES) {
      add(v({ monthCounting: mc, interestDueCycle: mc === 'BLOCKS_OF_30_DAYS' ? { kind: 'DAYS', days: 30 } : { kind: 'MONTHLY_ON_LOAN_DAY' } }));
    }
    for (const f of FIRST_STUB_CYCLES) add(v({ interestDueCycle: { kind: 'CALENDAR_MONTH_END' }, firstStubCycle: f }));
    for (const d of DAY_COUNT_RULES) add(v({ dayCount: d }));
    for (const on of PART_MONTH_APPLIES_ON) {
      for (const ch of PART_MONTH_CHARGES) {
        const base = { partMonthAsFull: { thresholdDays: 10 }, partMonthAppliesOn: on, partMonthCharge: ch };
        if (ch === 'ONE_MONTH_AT_MONTHLY_RATE') {
          for (const r of [...PART_MONTH_AFTER_BY_DAYS_RULES, null]) add(v({ ...base, partMonthAfterByDays: r }));
        } else add(v(base));
      }
      add(v({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', partMonthAsFull: { thresholdDays: 10 }, partMonthAppliesOn: on, partMonthCharge: null }));
    }
    for (const b of PENAL_BASES) for (const s of PENAL_START_RULES) for (const f of PENAL_FROM) add(v({ penalBasis: b, penalStart: s, penalFrom: f }));
    add(v({ penalRateBps: 0, penalBasis: null, penalStart: null, penalFrom: null }));
    add(v({ minimumDays: 0, graceDays: 0 }));
    for (const r of ROUNDING_MODES) {
      for (const s of ROUNDING_SCOPES) {
        if (r === 'RUPEE_UP') add(v({ roundingMode: r, roundingTieBreak: null, roundingApplies: s }));
        else for (const t of ROUNDING_TIE_BREAKS) add(v({ roundingMode: r, roundingTieBreak: t, roundingApplies: s }));
      }
    }
    add(v({ allocationOrder: [...ALLOCATION_BUCKETS].reverse() }));
    add(v({ tenure: { unit: 'DAYS', count: 90 }, monthCounting: 'CALENDAR_FROM_LOAN_DATE' }));
    add(v({ maxLtvBps: null }));
    const all = [...seen].join('\n');
    for (const phrase of [
      'divided by 30', 'multiplied by 12 and divided by 365', 'whole months are charged at the monthly rate', 'divided by 365',
      'number of days in that year', 'every 30 days from the loan date', 'last day of every calendar month', '10 days or more is charged as a full month',
      'both the loan date and the day of payment or closing are charged', 'exactly one month at the monthly rate', 'days to the end of that month',
      'only when the loan is closed', 'at any payment, closing or statement', 'falls due at the end of its own month', 'is added to the next month',
      'on the principal', 'on the overdue interest', 'after the tenure ends', 'from the due date itself', 'No penal interest',
      'no minimum interest period', 'nearest rupee', 'up to the next whole rupee', 'to the even', 'each day', 'only the total',
      'first to principal, then to penal interest, then to interest', 'Tenure: 90 days',
    ]) {
      expect(all).toContain(phrase);
    }
  });
});

describe('rate, tenure and tenure end', () => {
  it('rate text', () => {
    expect(interestRateText(TERMS)).toBe('3% per month');
    expect(interestRateText(v({ interestBasis: 'ANNUAL_RATE', rateBps: 1875, monthlyToDaily: null, annualToDaily: 'DIV_365' }))).toBe('18.75% per year');
  });
  it('tenure text', () => {
    expect(tenureText(TERMS)).toBe('12 months');
    expect(tenureText(v({ tenure: { unit: 'MONTHS', count: 1 } }))).toBe('1 month');
    expect(tenureText(v({ tenure: { unit: 'DAYS', count: 90 } }))).toBe('90 days');
  });
  it('tenure end: calendar months keep the loan day, else that month’s last day', () => {
    expect(tenureEndDate('2026-11-28', TERMS)).toBe('2027-11-28');
    expect(tenureEndDate('2027-01-31', v({ tenure: { unit: 'MONTHS', count: 1 } }))).toBe('2027-02-28');
    expect(tenureEndDate('2028-01-31', v({ tenure: { unit: 'MONTHS', count: 1 } }))).toBe('2028-02-29');
    expect(tenureEndDate('2026-08-31', v({ tenure: { unit: 'MONTHS', count: 3 } }))).toBe('2026-11-30');
  });
  it('tenure end: the one @mmgc/domain helper the interest engine also uses (M-6)', () => {
    expect(tenureEndDate).toBe(domainTenureEndDate);
  });
  it('tenure end: 30-day blocks and day tenures count days', () => {
    const blocks = v({ monthCounting: 'BLOCKS_OF_30_DAYS', interestDueCycle: { kind: 'DAYS', days: 30 }, tenure: { unit: 'MONTHS', count: 3 } });
    expect(tenureEndDate('2026-11-28', blocks)).toBe('2027-02-26');
    expect(tenureEndDate('2026-11-28', v({ tenure: { unit: 'DAYS', count: 90 } }))).toBe('2027-02-26');
  });
});

describe('no scheme rule can be left out of the agreement', () => {
  // Every field the agreement words, with a change to it (from a base) that must change the wording. Typed so a field
  // marked 'worded' in SCHEME_RULE_WORDING cannot be added without a variant here.
  const PART_MONTH: Partial<SchemeConfigV2> = {
    partMonthAsFull: { thresholdDays: 10 }, partMonthAppliesOn: 'CLOSING_ONLY', partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE',
  };
  const MONTH_END: Partial<SchemeConfigV2> = { interestDueCycle: { kind: 'CALENDAR_MONTH_END' }, firstStubCycle: 'OWN_CYCLE' };
  const ANNUAL: Partial<SchemeConfigV2> = { interestBasis: 'ANNUAL_RATE', rateBps: 1800, monthlyToDaily: null, annualToDaily: 'DIV_365' };
  const VARIANTS: Record<WordedSchemeRule, [Partial<SchemeConfigV2>, Partial<SchemeConfigV2>]> = {
    interestBasis: [{}, ANNUAL],
    rateBps: [{}, { rateBps: 275 }],
    monthlyToDaily: [{}, { monthlyToDaily: 'ANNUAL_365' }],
    annualToDaily: [ANNUAL, { ...ANNUAL, annualToDaily: 'DIV_DAYS_IN_YEAR' }],
    minimumDays: [{}, { minimumDays: 0 }],
    graceDays: [{}, { graceDays: 3 }],
    penalRateBps: [{}, { penalRateBps: 250 }],
    penalBasis: [{}, { penalBasis: 'PRINCIPAL' }],
    penalStart: [{}, { penalStart: 'AFTER_TENURE_END' }],
    penalFrom: [{}, { penalFrom: 'DUE_DATE' }],
    partMonthAsFull: [{}, PART_MONTH],
    partMonthCharge: [PART_MONTH, { ...PART_MONTH, partMonthCharge: 'EXTEND_TO_MONTH_END_DAYS' }],
    partMonthAppliesOn: [PART_MONTH, { ...PART_MONTH, partMonthAppliesOn: 'ANY_SETTLEMENT', partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' }],
    partMonthAfterByDays: [
      { ...PART_MONTH, partMonthAppliesOn: 'ANY_SETTLEMENT', partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' },
      { ...PART_MONTH, partMonthAppliesOn: 'ANY_SETTLEMENT', partMonthAfterByDays: 'DAYS_KEPT_PLUS_MONTHLY_SHARE' },
    ],
    dayCount: [{}, { dayCount: 'BOTH_DAYS_CHARGED' }],
    firstStubCycle: [MONTH_END, { ...MONTH_END, firstStubCycle: 'FOLD_INTO_NEXT' }],
    monthCounting: [{}, { monthCounting: 'BLOCKS_OF_30_DAYS', interestDueCycle: { kind: 'DAYS', days: 30 } }],
    interestDueCycle: [{}, MONTH_END],
    roundingMode: [{}, { roundingMode: 'RUPEE' }],
    roundingTieBreak: [{}, { roundingTieBreak: 'HALF_EVEN' }],
    roundingApplies: [{}, { roundingApplies: 'PER_DAY' }],
    allocationOrder: [{}, { allocationOrder: ['PRINCIPAL', 'PENAL', 'INTEREST'] }],
    tenure: [{}, { tenure: { unit: 'MONTHS', count: 6 } }],
    maxLtvBps: [{}, { maxLtvBps: 7000 }],
  };

  it('every field of a scheme config is classified (worded or not a charging rule)', () => {
    expect(Object.keys(TERMS).sort()).toEqual(Object.keys(SCHEME_RULE_WORDING).sort());
  });

  it.each(Object.entries(VARIANTS))('changing %s changes the agreement wording', (_key, [base, changed]) => {
    const text = (c: SchemeConfigV2) => schemeTermsLines(c, { tenureEndDate: '2027-11-28' }).join('\n');
    expect(text(v(changed))).not.toBe(text(v(base)));
  });

  it('with no grace days, penal from the due date does not mention grace days being charged', () => {
    const lines = schemeTermsLines(v({ graceDays: 0, penalFrom: 'DUE_DATE' })).join(' ');
    expect(lines).not.toMatch(/grace days are charged/);
    expect(lines).toContain('charged from the due date itself');
    expect(schemeTermsLines(v({ graceDays: 0, penalFrom: 'GRACE_END' })).join(' ')).toContain('charged from the day after the due date');
  });

  it('says nothing about part months when the scheme never counts months', () => {
    const daily = v({ monthCounting: null, interestDueCycle: { kind: 'DAYS', days: 30 }, tenure: { unit: 'DAYS', count: 90 } });
    expect(schemeTermsLines(daily).join(' ')).not.toMatch(/Part months/);
    expect(schemeTermsLines(TERMS).join(' ')).toMatch(/Part months/);
  });
});

describe('part months and due dates stay true under every combination', () => {
  it('a part month counted as full says when it applies and what it costs', () => {
    const pm = (patch: Partial<SchemeConfigV2>) =>
      schemeTermsLines(v({ partMonthAsFull: { thresholdDays: 10 }, ...patch })).find((l) => l.startsWith('Part months'))!;
    expect(pm({ partMonthAppliesOn: 'CLOSING_ONLY', partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE' })).toBe(
      'Part months: only when the loan is closed, a part month of 10 days or more is charged as a full month — exactly one month at the monthly rate. At other times, and when shorter, a part month is charged only for its days. If an earlier payment already charged some days of that month by the day, how the rest of that month is charged is not set in this scheme yet.');
    expect(pm({ partMonthAppliesOn: 'ANY_SETTLEMENT', partMonthCharge: 'EXTEND_TO_MONTH_END_DAYS' })).toBe(
      'Part months: at any payment, closing or statement, a part month of 10 days or more is charged as a full month — the days to the end of that month are charged at the daily rate. A shorter part month is charged only for its days.');
    expect(pm({ partMonthAppliesOn: 'ANY_SETTLEMENT', partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' })).toBe(
      'Part months: at any payment, closing or statement, a part month of 10 days or more is charged as a full month — exactly one month at the monthly rate. A shorter part month is charged only for its days. If an earlier payment already charged some days of that month by the day, the month still costs exactly one month in all: the rest of it costs one month less what was already charged (never less than nothing).');
    // Review C1: only at closing needs the rule too (the payments before the closing charge by the day).
    expect(pm({ partMonthAppliesOn: 'CLOSING_ONLY', partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', partMonthAfterByDays: 'DAYS_KEPT_PLUS_MONTHLY_SHARE' })).toBe(
      'Part months: only when the loan is closed, a part month of 10 days or more is charged as a full month — exactly one month at the monthly rate. At other times, and when shorter, a part month is charged only for its days. If an earlier payment already charged some days of that month by the day, those days keep that charge and each remaining day of the month costs the monthly rate divided by the number of days in that month.');
    // Review I1: a loan booked under a version saved before the rule existed still gets its documents; they say it is not set.
    expect(pm({ partMonthAppliesOn: 'ANY_SETTLEMENT', partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE' })).toMatch(/how the rest of that month is charged is not set in this scheme yet\.$/);
    expect(pm({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', partMonthAppliesOn: 'ANY_SETTLEMENT', partMonthCharge: null })).toBe(
      'Part months: at any payment, closing or statement, a part month of 10 days or more is charged as a full month at the monthly rate. A shorter part month is charged only for its days.');
  });

  it('dues at each month end say how the first part month falls due', () => {
    const due = (f: 'OWN_CYCLE' | 'FOLD_INTO_NEXT') =>
      schemeTermsLines(v({ interestDueCycle: { kind: 'CALENDAR_MONTH_END' }, firstStubCycle: f })).find((l) => l.startsWith('Interest falls due'))!;
    expect(due('OWN_CYCLE')).toBe('Interest falls due on the last day of every calendar month. For a loan not taken on the 1st, the first part month falls due at the end of its own month (a loan of 20 Jan has its first interest due on 31 Jan).');
    expect(due('FOLD_INTO_NEXT')).toBe('Interest falls due on the last day of every calendar month. For a loan not taken on the 1st, the first part month is added to the next month (a loan of 20 Jan has its first interest, from 20 Jan, due at the end of February).');
  });

  it('the sample scheme of the preview has exactly the engine’s shape', async () => {
    const { SAMPLE_TERMS } = await import('./sample');
    expect(Object.keys(SAMPLE_TERMS).sort()).toEqual(Object.keys(TERMS).sort());
  });
});
