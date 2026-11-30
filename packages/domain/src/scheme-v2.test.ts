import { describe, expect, it } from 'vitest';
import {
  SchemeConfigError, SchemeNotBookableError, assertBookableSchemeConfig, monthCountingApplies, parseStoredSchemeConfig, schemeConfigV2For,
  schemeConfigV2Schema, upgradeSchemeConfigV1, type SchemeConfigV2,
} from './scheme-v2';
import type { SchemeConfig } from './scheme';

/** A complete, valid v2 monthly gold scheme. Every money-changing choice is written out. */
const monthly = (over: Partial<SchemeConfigV2> = {}): SchemeConfigV2 => ({
  schemaVersion: 2,
  interestBasis: 'MONTHLY_RATE',
  rateBps: 300,
  monthlyToDaily: 'DIV_30',
  annualToDaily: null,
  minimumDays: 15,
  graceDays: 7,
  penalRateBps: 200,
  penalBasis: 'OVERDUE_INTEREST',
  penalStart: 'AFTER_INTEREST_DUE',
  penalFrom: 'GRACE_END',
  partMonthAsFull: null,
  monthCounting: 'CALENDAR_FROM_LOAN_DATE',
  interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' },
  roundingMode: 'PAISA',
  roundingTieBreak: 'HALF_UP',
  roundingApplies: 'PER_BREAKDOWN_LINE',
  allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'],
  loanPerGramPaise: { '916': '500000' },
  maxLtvBps: 7500,
  tenure: { unit: 'MONTHS', count: 12 },
  minAmountPaise: null,
  maxAmountPaise: null,
  emiMethod: null,
  ...over,
});

const v1 = (over: Partial<SchemeConfig> = {}): SchemeConfig => ({
  interestMethod: 'MONTHLY',
  rateBps: 300,
  monthCounting: 'DAYS_30',
  partMonth: 'PRO_RATA',
  minimumDays: 15,
  graceDays: 7,
  penalRateBps: 200,
  penalBasis: 'OVERDUE_INTEREST',
  rounding: 'RUPEE',
  tenureMonths: 12,
  maxLtvBps: 7500,
  loanPerGramPaise: { '916': '500000' },
  emiMethod: null,
  ...over,
});

const issues = (value: unknown, loanType: 'GOLD' | 'BIKE' = 'GOLD') => {
  const r = schemeConfigV2For(loanType).safeParse(value);
  return r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
};

describe('scheme config v2', () => {
  it('accepts a complete monthly scheme', () => {
    expect(issues(monthly())).toEqual([]);
  });

  it('requires the monthly-to-daily conversion for a monthly rate, with no default', () => {
    const { monthlyToDaily: _drop, ...rest } = monthly();
    expect(issues(rest)).toContain('monthlyToDaily');
    expect(issues(monthly({ monthlyToDaily: null }))).toContain('monthlyToDaily');
    for (const c of ['DIV_30', 'ANNUAL_365', 'CALENDAR_MONTH_THEN_DAILY'] as const) {
      expect(issues(monthly({ monthlyToDaily: c }))).toEqual([]);
    }
  });

  it('an annual rate needs its own day count and no monthly conversion', () => {
    const annual = monthly({ interestBasis: 'ANNUAL_RATE', rateBps: 2400, monthlyToDaily: null, annualToDaily: 'DIV_365' });
    expect(issues(annual)).toEqual([]);
    expect(issues({ ...annual, annualToDaily: null })).toContain('annualToDaily');
    expect(issues({ ...annual, monthlyToDaily: 'DIV_30' })).toContain('monthlyToDaily');
    expect(issues({ ...monthly(), annualToDaily: 'DIV_365' })).toContain('annualToDaily');
  });

  it('part month as full is optional and off by default', () => {
    const { partMonthAsFull: _drop, ...rest } = monthly();
    const parsed = schemeConfigV2Schema.parse(rest);
    expect(parsed.partMonthAsFull).toBeNull();
    expect(issues(monthly({ partMonthAsFull: { thresholdDays: 16 } }))).toEqual([]);
    expect(issues(monthly({ partMonthAsFull: { thresholdDays: 0 } }))).toContain('partMonthAsFull.thresholdDays');
  });

  it('a penal rate needs a basis, a start rule and a from-date; no penal means none of them', () => {
    expect(issues(monthly({ penalBasis: null }))).toContain('penalBasis');
    expect(issues(monthly({ penalStart: null }))).toContain('penalStart');
    expect(issues(monthly({ penalFrom: null }))).toContain('penalFrom');
    const { penalFrom: _drop, ...noFrom } = monthly();
    expect(issues(noFrom)).toContain('penalFrom');
    expect(issues(monthly({ penalFrom: 'DUE_DATE' }))).toEqual([]);
    expect(issues(monthly({ penalRateBps: 0, penalBasis: null, penalStart: null, penalFrom: null }))).toEqual([]);
    expect(issues(monthly({ penalRateBps: 0 }))).toEqual(expect.arrayContaining(['penalBasis', 'penalStart', 'penalFrom']));
  });

  it('month counting is required exactly where months are counted, and empty everywhere else', () => {
    // Applies: calendar-month conversion, part months, a tenure in months, a due date on the loan day each month.
    const daysOnly = monthly({ monthCounting: null, tenure: { unit: 'DAYS', count: 365 }, interestDueCycle: { kind: 'DAYS', days: 30 } });
    expect(monthCountingApplies(daysOnly)).toBe(false);
    expect(issues(daysOnly)).toEqual([]);
    expect(issues({ ...daysOnly, monthCounting: 'BLOCKS_OF_30_DAYS' })).toContain('monthCounting');
    for (const over of [
      { monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY' as const },
      { partMonthAsFull: { thresholdDays: 16 } },
      { tenure: { unit: 'MONTHS' as const, count: 12 } },
      { interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' as const } },
    ]) {
      const c = { ...daysOnly, ...over };
      expect(monthCountingApplies(c)).toBe(true);
      expect(issues(c)).toContain('monthCounting');
      expect(issues({ ...c, monthCounting: 'CALENDAR_FROM_LOAN_DATE' })).toEqual([]);
    }
    expect(issues({ ...daysOnly, partMonthAsFull: { thresholdDays: 16 }, monthCounting: 'BLOCKS_OF_30_DAYS' })).toEqual([]);
    // "The loan day each month" is a calendar idea: 30-day blocks there would be the every-30-days cycle.
    expect(issues(monthly({ monthCounting: 'BLOCKS_OF_30_DAYS' }))).toContain('interestDueCycle');
  });

  it('the due cycle is every N days, on the loan day each month, or at each calendar month end', () => {
    expect(issues(monthly({ interestDueCycle: { kind: 'CALENDAR_MONTH_END' } }))).toEqual([]);
    expect(issues({ ...monthly(), interestDueCycle: { kind: 'CALENDAR_MONTH' } })).toContain('interestDueCycle.kind');
  });

  it('rounding to the nearest paisa or rupee needs a tie-break; rounding up has none', () => {
    expect(issues(monthly({ roundingTieBreak: null }))).toContain('roundingTieBreak');
    expect(issues(monthly({ roundingMode: 'RUPEE', roundingTieBreak: 'HALF_EVEN' }))).toEqual([]);
    expect(issues(monthly({ roundingMode: 'RUPEE', roundingTieBreak: null }))).toContain('roundingTieBreak');
    expect(issues(monthly({ roundingMode: 'RUPEE_UP', roundingTieBreak: null }))).toEqual([]);
    expect(issues(monthly({ roundingMode: 'RUPEE_UP', roundingTieBreak: 'HALF_UP' }))).toContain('roundingTieBreak');
  });

  it('rounding applies per day, per breakdown line or once per statement (no ambiguous "per charge")', () => {
    for (const r of ['PER_DAY', 'PER_BREAKDOWN_LINE', 'PER_STATEMENT'] as const) expect(issues(monthly({ roundingApplies: r }))).toEqual([]);
    expect(issues({ ...monthly(), roundingApplies: 'PER_CHARGE' })).toContain('roundingApplies');
    expect(issues({ ...monthly(), roundingAppliesTo: 'PER_STATEMENT' })).not.toEqual([]);
  });

  it('allocation order lists interest, penal and principal once each', () => {
    expect(issues(monthly({ allocationOrder: ['PRINCIPAL', 'INTEREST', 'PENAL'] }))).toEqual([]);
    expect(issues({ ...monthly(), allocationOrder: ['INTEREST', 'INTEREST', 'PRINCIPAL'] })).toContain('allocationOrder');
    expect(issues({ ...monthly(), allocationOrder: ['INTEREST', 'PENAL'] })).toContain('allocationOrder');
  });

  it('checks the due cycle, rounding, tenure and amount limits', () => {
    expect(issues(monthly({ interestDueCycle: { kind: 'DAYS', days: 30 } }))).toEqual([]);
    expect(issues({ ...monthly(), interestDueCycle: { kind: 'DAYS', days: 0 } })).toContain('interestDueCycle.days');
    expect(issues({ ...monthly(), roundingMode: 'RUPEE_NEAREST' })).toContain('roundingMode');
    expect(issues({ ...monthly(), roundingApplies: undefined })).toContain('roundingApplies');
    expect(issues(monthly({ tenure: { unit: 'DAYS', count: 365 } }))).toEqual([]);
    expect(issues(monthly({ minAmountPaise: '1000000', maxAmountPaise: '500000' }))).toContain('maxAmountPaise');
    expect(issues(monthly({ minAmountPaise: '500000', maxAmountPaise: '1000000' }))).toEqual([]);
  });

  it('a gold scheme needs loan per gram and a maximum LTV; other loans need an EMI method', () => {
    expect(issues(monthly({ loanPerGramPaise: {} }))).toContain('loanPerGramPaise');
    expect(issues(monthly({ maxLtvBps: null }))).toContain('maxLtvBps');
    expect(issues(monthly({ loanPerGramPaise: {}, maxLtvBps: null }), 'BIKE')).toContain('emiMethod');
    expect(issues(monthly({ loanPerGramPaise: {}, maxLtvBps: null, emiMethod: 'REDUCING' }), 'BIKE')).toEqual([]);
  });

  it('refuses unknown fields so typos are caught', () => {
    expect(issues({ ...monthly(), rateBPS: 300 })).not.toEqual([]);
  });
});

describe('upgrading v1 configs on read', () => {
  it('maps the v1 choices that have a direct v2 meaning', () => {
    const { config } = upgradeSchemeConfigV1(v1());
    expect(config).toMatchObject({
      schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps: 300, monthlyToDaily: 'DIV_30', annualToDaily: null,
      minimumDays: 15, graceDays: 7, penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST', partMonthAsFull: null,
      roundingMode: 'RUPEE', roundingTieBreak: 'HALF_UP', tenure: { unit: 'MONTHS', count: 12 }, maxLtvBps: 7500, loanPerGramPaise: { '916': '500000' },
      minAmountPaise: null, maxAmountPaise: null, emiMethod: null,
    });
    expect(schemeConfigV2For('GOLD').safeParse(config).success).toBe(true);
  });

  it('lists every rule v1 never captured as assumed, so the scheme cannot be booked until an MD saves it again', () => {
    const { assumed } = upgradeSchemeConfigV1(v1());
    expect(assumed).toEqual([
      'penalStart', 'penalFrom', 'monthCounting', 'interestDueCycle', 'roundingTieBreak', 'roundingApplies', 'allocationOrder',
    ]);
  });

  it('every upgraded config passes the v2 rules (calendar / 30-day counting, daily, round-up, no penal)', () => {
    for (const over of [
      {}, { monthCounting: 'CALENDAR' as const }, { interestMethod: 'DAILY' as const, rateBps: 2400 }, { partMonth: 'ROUND_UP' as const },
      { penalRateBps: 0 }, { rounding: 'RUPEE_UP' as const }, { rounding: 'PAISA' as const },
    ]) {
      expect(schemeConfigV2For('GOLD').safeParse(upgradeSchemeConfigV1(v1(over)).config).success).toBe(true);
    }
  });

  it('30-day month counting becomes 30-day blocks with dues every 30 days; calendar becomes the loan day each month', () => {
    expect(upgradeSchemeConfigV1(v1()).config).toMatchObject({ monthCounting: 'BLOCKS_OF_30_DAYS', interestDueCycle: { kind: 'DAYS', days: 30 } });
    expect(upgradeSchemeConfigV1(v1({ monthCounting: 'CALENDAR' })).config).toMatchObject({
      monthCounting: 'CALENDAR_FROM_LOAN_DATE', interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' },
    });
  });

  it('rounding up needs no tie-break, so it is not assumed', () => {
    const up = upgradeSchemeConfigV1(v1({ rounding: 'RUPEE_UP' }));
    expect(up.config.roundingTieBreak).toBeNull();
    expect(up.assumed).not.toContain('roundingTieBreak');
  });

  it('calendar month counting and daily schemes are interpretations, so they are listed too', () => {
    const cal = upgradeSchemeConfigV1(v1({ monthCounting: 'CALENDAR' }));
    expect(cal.config.monthlyToDaily).toBe('CALENDAR_MONTH_THEN_DAILY');
    expect(cal.assumed).toContain('monthlyToDaily');
    const daily = upgradeSchemeConfigV1(v1({ interestMethod: 'DAILY', rateBps: 2400 }));
    expect(daily.config).toMatchObject({ interestBasis: 'ANNUAL_RATE', monthlyToDaily: null, annualToDaily: 'DIV_365', partMonthAsFull: null });
    expect(daily.assumed).toContain('annualToDaily');
  });

  it('maps round-up part months, principal penal basis and no penal', () => {
    expect(upgradeSchemeConfigV1(v1({ partMonth: 'ROUND_UP' })).config.partMonthAsFull).toEqual({ thresholdDays: 1 });
    expect(upgradeSchemeConfigV1(v1({ penalBasis: 'OUTSTANDING_PRINCIPAL' })).config.penalBasis).toBe('PRINCIPAL');
    const none = upgradeSchemeConfigV1(v1({ penalRateBps: 0 }));
    expect(none.config).toMatchObject({ penalBasis: null, penalStart: null, penalFrom: null });
    expect(none.assumed).not.toContain('penalStart');
    expect(none.assumed).not.toContain('penalFrom');
  });
});

describe('parseStoredSchemeConfig', () => {
  it('reads a v2 config as is', () => {
    expect(parseStoredSchemeConfig(monthly())).toEqual({ config: monthly(), upgradedFrom: null, assumed: [] });
  });
  it('upgrades a v1 config (no schemaVersion)', () => {
    const r = parseStoredSchemeConfig(v1());
    expect(r.upgradedFrom).toBe(1);
    expect(r.config.schemaVersion).toBe(2);
    expect(r.assumed.length).toBeGreaterThan(0);
  });
  it('a stored v2 config carrying an "assumed" list is refused (v2 is strict; assumed exists only on read)', () => {
    expect(() => parseStoredSchemeConfig({ ...monthly(), assumed: [] })).toThrow(SchemeConfigError);
  });
  it('assertBookableSchemeConfig refuses an upgraded v1 version until an MD saves it again', () => {
    expect(assertBookableSchemeConfig(parseStoredSchemeConfig(monthly()))).toEqual(monthly());
    expect(() => assertBookableSchemeConfig(parseStoredSchemeConfig(v1()))).toThrow(SchemeNotBookableError);
  });
  it('throws a SchemeConfigError for anything else', () => {
    expect(() => parseStoredSchemeConfig({ schemaVersion: 3 })).toThrow(SchemeConfigError);
    expect(() => parseStoredSchemeConfig({ interestMethod: 'MONTHLY' })).toThrow(SchemeConfigError);
    expect(() => parseStoredSchemeConfig(null)).toThrow(SchemeConfigError);
  });
});
