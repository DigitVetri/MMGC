import { describe, expect, it } from 'vitest';
import {
  ALLOCATION_BUCKETS, ANNUAL_TO_DAILY, MONTH_COUNTING_RULES, MONTHLY_TO_DAILY, PENAL_BASES, PENAL_FROM, PENAL_START_RULES, ROUNDING_MODES,
  ROUNDING_SCOPES, ROUNDING_TIE_BREAKS, schemeConfigV2Schema, type SchemeConfigV2,
} from '@mmgc/domain';
import { interestRateText, schemeTermsLines, tenureEndDate, tenureText } from './terms';

/** A complete v2 config (every money rule chosen) — the same shape as TEST_SCHEME_CONFIG_V2. */
export const TERMS: SchemeConfigV2 = schemeConfigV2Schema.parse({
  schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps: 300, monthlyToDaily: 'DIV_30', annualToDaily: null, minimumDays: 15,
  graceDays: 7, penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE', penalFrom: 'GRACE_END',
  partMonthAsFull: null, monthCounting: 'CALENDAR_FROM_LOAN_DATE', interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' }, roundingMode: 'PAISA',
  roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_BREAKDOWN_LINE', allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'],
  loanPerGramPaise: { '916': '500000' }, maxLtvBps: 7500, tenure: { unit: 'MONTHS', count: 12 }, minAmountPaise: null, maxAmountPaise: null,
  emiMethod: null,
});

const v = (patch: Partial<SchemeConfigV2>): SchemeConfigV2 => schemeConfigV2Schema.parse({ ...TERMS, ...patch });

describe('scheme terms in plain words', () => {
  it('states every rule of the standard test scheme', () => {
    expect(schemeTermsLines(TERMS, { tenureEndDate: '2027-11-28' })).toMatchInlineSnapshot(`
      [
        "Interest: 3% per month, simple interest on the outstanding principal, charged for each day the loan is open.",
        "Daily interest: the monthly rate divided by 30 for each day.",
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
    add(v({ interestDueCycle: { kind: 'CALENDAR_MONTH_END' } }));
    add(v({ partMonthAsFull: { thresholdDays: 10 } }));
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
  it('tenure end: 30-day blocks and day tenures count days', () => {
    const blocks = v({ monthCounting: 'BLOCKS_OF_30_DAYS', interestDueCycle: { kind: 'DAYS', days: 30 }, tenure: { unit: 'MONTHS', count: 3 } });
    expect(tenureEndDate('2026-11-28', blocks)).toBe('2027-02-26');
    expect(tenureEndDate('2026-11-28', v({ tenure: { unit: 'DAYS', count: 90 } }))).toBe('2027-02-26');
  });
});
