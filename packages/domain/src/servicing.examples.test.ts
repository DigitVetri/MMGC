// Hand-computed worked examples for the 3b servicing engine (arithmetic in the comments). Unless a test says otherwise:
// ₹1,00,000 lent on 1 Jan 2026 at 3% a month ÷ 30 (₹100 a day per lakh), loan day charged and the as-of day not, per-line
// rounding to the paisa (half up), no penal, no minimum days.
import { describe, expect, it } from 'vitest';
import { LAKH, cfg, stored } from '../test/interest-helpers';
import { missingSchemeRules } from './scheme-v2';
import { Book, KEEP, checkServicingInvariants, uid } from '../test/servicing-helpers';
import { accrue } from './interest';
import { EngineRuleRequiredError, LoanEventError } from './loan-balance';
import { loanBalance } from './loan-figures';
import type { SchemeConfigV2Input } from './scheme-v2';
import type { SchemeCandidate } from './appraisal';
import {
  TOP_UP_SETTLES, interestToRecognise, partReleaseRequirement, paymentEventFrom, paymentPlan, renewalRequirement, repaymentHistory, servicingDues,
  settlementQuote, topUpDeduction, topUpEligibility,
} from './servicing';
import { MMGC_STANDARD_SCHEME_CHOICES, eventColumnsFor, paymentPayloadSchema, topUpRulesSchema } from './servicing-events';

const S = (over: Partial<SchemeConfigV2Input> = {}) => stored(cfg(over));
const ORDER = ['INTEREST', 'PENAL', 'PRINCIPAL'] as const;
/** Due every 30 days from the loan date, 7 grace days, penal 2% a month on the overdue interest after the grace days. */
const PENAL = {
  interestDueCycle: { kind: 'DAYS' as const, days: 30 }, graceDays: 7, penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST' as const,
  penalStart: 'AFTER_INTEREST_DUE' as const, penalFrom: 'GRACE_END' as const,
};

describe('payments: principal repaid reduces the base from its date; interest paid is settled', () => {
  it('₹13,000 on 31 Jan (₹3,000 interest + ₹10,000 principal): to 2 Mar, 30 days on ₹90,000 = ₹2,700 due', () => {
    // 1 Jan → 31 Jan: 30 × ₹100 = ₹3,000, paid. 31 Jan → 2 Mar: 30 days on ₹90,000 at ₹90 a day = ₹2,700.
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    b.pay('2026-01-31', { interest: 300_000n, penal: 0n, principal: 1_000_000n });
    const d = servicingDues(b.events, S(), '2026-03-02');
    checkServicingInvariants(d.accrual);
    expect([d.principalPaise, d.interestDuePaise, d.penalDuePaise]).toEqual([9_000_000n, 270_000n, 0n]);
    expect(d.accrual.breakdown.map((l) => [l.kind, l.from, l.to, l.amountPaise])).toEqual([
      ['INTEREST', '2026-01-01', '2026-01-31', 300_000n], ['INTEREST', '2026-01-31', '2026-03-02', 270_000n], ['PAYMENT', '2026-01-31', '2026-01-31', -300_000n],
    ]);
    expect(d.accrual.breakdown[2]!.formula).toBe('Payment (CASH) on 31 Jan 2026: interest ₹3,000, penal ₹0, principal ₹10,000');
    expect(d.detail.principalRepaidPaise).toBe(1_000_000n);
  });

  it('both days charged: the payment day was charged on the old principal, so the reduction counts from the next day', () => {
    // 1 Jan → 31 Jan inclusive = 31 days = ₹3,100 (what a closing quote on 31 Jan charges), paid with ₹10,000 principal.
    // 1 Feb → 2 Mar inclusive = 30 days on ₹90,000 = ₹2,700.
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    b.pay('2026-01-31', { interest: 310_000n, penal: 0n, principal: 1_000_000n });
    const d = servicingDues(b.events, S({ dayCount: 'BOTH_DAYS_CHARGED' }), '2026-03-02');
    expect(d.accrual.breakdown.filter((l) => l.kind === 'INTEREST').map((l) => [l.from, l.to, l.amountPaise])).toEqual([
      ['2026-01-01', '2026-02-01', 310_000n], ['2026-02-01', '2026-03-03', 270_000n],
    ]);
    expect(d.interestDuePaise).toBe(270_000n);
  });

  it('dues are settled oldest first: penal on overdue interest runs on what is still unpaid after the grace days, and stops when paid', () => {
    // Due ₹3,000 on 31 Jan; grace to 7 Feb; penal from 7 Feb (GRACE_END). ₹2,000 paid on 10 Feb, ₹1,000 on 20 Feb.
    // Penal 7 Feb → 10 Feb on ₹3,000: 3,00,000 × 2% × 3/30 = 600. 10 Feb → 20 Feb on ₹1,000: 1,00,000 × 2% × 10/30 = 666.67 → 667.
    // Paid in full on 20 Feb: no penal after it. As of 1 Mar: interest 1 Jan → 1 Mar = 59 days = ₹5,900; paid ₹3,000.
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    b.pay('2026-02-10', { interest: 200_000n, penal: 0n, principal: 0n });
    b.pay('2026-02-20', { interest: 100_000n, penal: 0n, principal: 0n });
    const d = servicingDues(b.events, S(PENAL), '2026-03-01');
    checkServicingInvariants(d.accrual);
    expect(d.accrual.breakdown.filter((l) => l.kind === 'PENAL').map((l) => [l.from, l.to, l.basePaise, l.amountPaise])).toEqual([
      ['2026-02-07', '2026-02-10', 300_000n, 600n], ['2026-02-10', '2026-02-20', 100_000n, 667n],
    ]);
    expect(d.accrual.breakdown.find((l) => l.kind === 'PENAL' && l.from === '2026-02-10')!.formula).toContain(
      'Penal on ₹1,000 still unpaid of the interest of ₹3,000 due 31 Jan 2026, paid on 20 Feb 2026, 20 days after the due date, 7 grace days, charged after the grace days',
    );
    expect([d.interestDuePaise, d.penalDuePaise]).toEqual([290_000n, 1_267n]);
    expect(d.detail.items.map((i) => [i.dueDate, i.amountPaise, i.paidPaise, i.status, i.paidOn])).toEqual([
      ['2026-01-31', 300_000n, 300_000n, 'PAID', '2026-02-20'], ['2026-03-02', 290_000n, 0n, 'NOT_YET_DUE', null],
    ]);
    expect(d.detail.overdue).toEqual([{ kind: 'INTEREST', dueDate: '2026-01-31', overdueFrom: '2026-02-08', settledOn: '2026-02-20' }]);
  });

  it('a payment within the grace days leaves no penal; penal on the principal runs only while an interest due is overdue', () => {
    // Paid on 7 Feb (the last grace day): no penal. Principal basis, paid on 20 Feb: penal 7 Feb → 20 Feb on ₹1,00,000 =
    // 1,00,00,000 × 2% × 13/30 = 86,666.67 → 86,667; nothing after.
    const inGrace = new Book();
    inGrace.disburse('2026-01-01', LAKH);
    inGrace.pay('2026-02-07', { interest: 300_000n, penal: 0n, principal: 0n });
    expect(servicingDues(inGrace.events, S(PENAL), '2026-03-01').penalDuePaise).toBe(0n);
    const late = new Book();
    late.disburse('2026-01-01', LAKH);
    late.pay('2026-02-20', { interest: 300_000n, penal: 0n, principal: 0n });
    const d = servicingDues(late.events, S({ ...PENAL, penalBasis: 'PRINCIPAL' }), '2026-03-01');
    expect(d.accrual.breakdown.filter((l) => l.kind === 'PENAL').map((l) => [l.from, l.to, l.amountPaise])).toEqual([['2026-02-07', '2026-02-20', 86_667n]]);
  });
});

describe('a settlement never re-prices what it charged (engine rules derived from the scheme, so the ledger stays the engine)', () => {
  // ₹1,00,000 from 15 Jan 2026 at 3% ÷ 30; loan months 15 Jan, 15 Feb (28 days), 15 Mar; a part month counts as one month
  // at the monthly rate on any settlement.
  const ONE_MONTH = (threshold: number) => ({ monthCounting: 'CALENDAR_FROM_LOAN_DATE' as const, partMonthAsFull: { thresholdDays: threshold },
    partMonthAppliesOn: 'ANY_SETTLEMENT' as const, partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE' as const });
  it('a part month settled as one month stays one month after it finishes (₹3,000, not 28/30 = ₹2,800)', () => {
    // Paid 20 Feb: 15 Jan → 15 Feb by days 31 × ₹100 = ₹3,100 + the part month as one month ₹3,000 = ₹6,100.
    // As of 20 Mar: ₹3,100 + ₹3,000 (kept) + the new part month ₹3,000 = ₹9,100 charged, ₹3,000 due. Without the
    // payment the finished February is 28 × ₹100 = ₹2,800 (3a): ₹8,900.
    const b = new Book();
    b.disburse('2026-01-15', LAKH);
    b.pay('2026-02-20', { interest: 610_000n, penal: 0n, principal: 0n });
    const d = servicingDues(b.events, S(ONE_MONTH(1)), '2026-03-20');
    checkServicingInvariants(d.accrual);
    expect([d.detail.interestChargedPaise, d.interestDuePaise]).toEqual([910_000n, 300_000n]);
    expect(d.accrual.breakdown[1]!.formula).toContain('counted as one month at the monthly rate when it was settled on 20 Feb 2026');
    expect(accrue([b.events[0]!], S(ONE_MONTH(1)), '2026-03-20').interestPaise).toBe(890_000n);
  });
  it('days charged by days before their month counted as full keep that price; the rest of the month per the scheme rule (I-2)', () => {
    // Threshold 10. Paid 20 Feb (5 days into the month: not yet a part month): 36 × ₹100 = ₹3,600 interest + ₹90,000
    // principal. As of 1 Mar (14 days in: the month 15 Feb → 15 Mar, 28 days, counts as one month): 15 Jan → 20 Feb stays
    // by days on ₹1,00,000, the one line it was charged as = ₹3,600. The rest, 20 Feb → 15 Mar (23 days) on ₹10,000:
    // DAYS_KEPT_PLUS_MONTHLY_SHARE: 10,00,000 × 3% × 23/28 = 24,642.86 → 24,643.
    // MONTH_COSTS_ONE_MONTH: (1 month − 5 days ÷ 30) = 5/6 of a month: 10,00,000 × 3% × 5/6 = 25,000.
    const b = new Book();
    b.disburse('2026-01-15', LAKH);
    b.pay('2026-02-20', { interest: 360_000n, penal: 0n, principal: 9_000_000n });
    const lines = (d: ReturnType<typeof servicingDues>) => d.accrual.breakdown.filter((l) => l.kind === 'INTEREST').map((l) => [l.from, l.to, l.amountPaise]);
    const kept = servicingDues(b.events, S(ONE_MONTH(10)), '2026-03-01', { partMonthAfterByDays: 'DAYS_KEPT_PLUS_MONTHLY_SHARE' });
    checkServicingInvariants(kept.accrual);
    expect(lines(kept)).toEqual([['2026-01-15', '2026-02-20', 360_000n], ['2026-02-20', '2026-03-15', 24_643n]]);
    expect(kept.interestDuePaise).toBe(24_643n);
    const month = servicingDues(b.events, S(ONE_MONTH(10)), '2026-03-01', { partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' });
    checkServicingInvariants(month.accrual);
    expect(lines(month)).toEqual([['2026-01-15', '2026-02-20', 360_000n], ['2026-02-20', '2026-03-15', 25_000n]]);
    expect(month.accrual.breakdown[1]!.formula).toContain('(1 month − 5 days already charged by days ÷ 30) × 23/23');
  });

  it('I-2: a part month counted as one month after a payment earlier in it — the scheme rule decides; without it the loan is refused', () => {
    // ₹1,00,000 from 1 Jan at 3% ÷ 30; a part month of at least 15 days counts as one month at the monthly rate on any
    // settlement. Interest paid on 11 Jan: 10 days by days = ₹1,000 (fewer than 15 days: not a part month yet).
    // Quote on 21 Jan (20 days in): the month 1 Jan → 1 Feb (31 days) counts as one month = ₹3,000.
    //   MONTH_COSTS_ONE_MONTH: the rest = ₹3,000 − ₹1,000 = ₹2,000 (the month costs ₹3,000, as with no early payment).
    //   DAYS_KEPT_PLUS_MONTHLY_SHARE: 21/31 × ₹3,000 = ₹2,032.258 → ₹2,032.26 (the month costs ₹3,032.26).
    // In a 28-day month (1 Feb, paid 11 Feb, quote 21 Feb): ₹2,000 vs 18/28 × ₹3,000 = ₹1,928.57.
    const s = S(ONE_MONTH(15));
    const quote = (start: string, paid: string, asOf: string, rule?: 'MONTH_COSTS_ONE_MONTH' | 'DAYS_KEPT_PLUS_MONTHLY_SHARE') => {
      const b = new Book();
      b.disburse(start, LAKH);
      b.pay(paid, { interest: 100_000n, penal: 0n, principal: 0n });
      return { b, d: () => servicingDues(b.events, s, asOf, rule === undefined ? {} : { partMonthAfterByDays: rule }) };
    };
    expect(quote('2026-01-01', '2026-01-11', '2026-01-21', 'MONTH_COSTS_ONE_MONTH').d().interestDuePaise).toBe(200_000n);
    expect(quote('2026-01-01', '2026-01-11', '2026-01-21', 'DAYS_KEPT_PLUS_MONTHLY_SHARE').d().interestDuePaise).toBe(203_226n);
    expect(quote('2026-02-01', '2026-02-11', '2026-02-21', 'MONTH_COSTS_ONE_MONTH').d().interestDuePaise).toBe(200_000n);
    expect(quote('2026-02-01', '2026-02-11', '2026-02-21', 'DAYS_KEPT_PLUS_MONTHLY_SHARE').d().interestDuePaise).toBe(192_857n);
    // No rule: refused (never guessed); the loan page shows it as unreadable until the scheme rule is set.
    const none = quote('2026-01-01', '2026-01-11', '2026-01-21');
    expect(() => none.d()).toThrow(EngineRuleRequiredError);
    expect(loanBalance({ source: 'NATIVE', loanDate: '2026-01-01', openingAnchor: null, scheme: s, events: none.b.events }, '2026-01-21'))
      .toMatchObject({ kind: 'UNREADABLE', problem: 'EVENTS' });
    // Since 2 Dec the scheme field holds the rule (services never pass the option): the same figures, and it wins.
    expect(servicingDues(none.b.events, S({ ...ONE_MONTH(15), partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' }), '2026-01-21').interestDuePaise).toBe(200_000n);
    expect(servicingDues(none.b.events, S({ ...ONE_MONTH(15), partMonthAfterByDays: 'DAYS_KEPT_PLUS_MONTHLY_SHARE' }), '2026-01-21', { partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' })
      .interestDuePaise).toBe(203_226n);
    // With no payment earlier in the month the rule is not needed: one month = ₹3,000.
    const plain = new Book();
    plain.disburse('2026-01-01', LAKH);
    expect(servicingDues(plain.events, s, '2026-01-21').interestDuePaise).toBe(300_000n);
  });
  it('review C1: only at closing needs the rule too — interest paid mid-month, then closed later in the same loan month', () => {
    // ₹1,00,000 from 15 Jan 2026 at 3% ÷ 30; a part month of 15+ days counts as ONE month at the monthly rate, only at
    // closing. Paid 20 Feb (everything due): 15 Jan → 20 Feb by days 36 × ₹100 = ₹3,600 (÷ 30 charges every day by
    // days; the part month 15 → 20 Feb is not a closing, so by days: ₹500 of it). Closing quote on 5 Mar: the part month
    // 15 Feb → 15 Mar (28 days) has 18 days (≥ 15), so it counts as one month at ₹3,000.
    //   MONTH_COSTS_ONE_MONTH: the rest = ₹3,000 − ₹500 = ₹2,500 → the month costs ₹3,000 in all.
    //   DAYS_KEPT_PLUS_MONTHLY_SHARE: the rest = 23/28 × ₹3,000 = ₹2,464.2857 → ₹2,464.29.
    const ONE_MONTH_AT_CLOSING = { ...ONE_MONTH(15), partMonthAppliesOn: 'CLOSING_ONLY' as const };
    const b = new Book();
    b.disburse('2026-01-15', LAKH);
    b.pay('2026-02-20', { interest: 360_000n, penal: 0n, principal: 0n });
    const quote = (rule?: 'MONTH_COSTS_ONE_MONTH' | 'DAYS_KEPT_PLUS_MONTHLY_SHARE') =>
      settlementQuote(b.events, S({ ...ONE_MONTH_AT_CLOSING, ...(rule ? { partMonthAfterByDays: rule } : {}) }), '2026-03-05', { customerCreditPaise: 0n });
    expect(quote('MONTH_COSTS_ONE_MONTH').interestDuePaise).toBe(250_000n);
    expect(quote('DAYS_KEPT_PLUS_MONTHLY_SHARE').interestDuePaise).toBe(246_429n);
    // Without it the closing is refused, and the scheme says so: not bookable until an MD chooses it (no longer silent).
    expect(() => quote()).toThrow(EngineRuleRequiredError);
    expect(missingSchemeRules(cfg(ONE_MONTH_AT_CLOSING))).toEqual(['partMonthAfterByDays']);
  });
  it('per-line rounding: days charged by days keep the line they were rounded in when their month later counts as full', () => {
    // ₹30,900 from 5 Jul 2026 at 0.01% a month ÷ 30 = 10.3 paise a day; dues at each month end; threshold 2 days.
    // As of 6 Aug (1 day into the month from 5 Aug: not a part month yet): 5 Jul → 1 Aug 27 days = 278.1 → 278 paise;
    // 1 Aug → 6 Aug 5 days = 51.5 → 52 (half up). ₹3.30 charged and paid that day.
    // As of 7 Aug (2 days in: one month at ÷ 31 a day): 1 Aug → 6 Aug stays the one line of 52 — split at 5 Aug it would
    // be 41.2 → 41 + 10.3 → 10 = 51, a paisa less than the ledger already recognised; 6 Aug → 5 Sep at 309 paise a month
    // ÷ 31, split at the 1 Sep due date: 26/31 = 259.16 → 259 and 4/31 = 39.87 → 40. Due 278 + 52 + 259 + 40 − 330 = 299.
    // (Rule I-2 DAYS_KEPT_PLUS_MONTHLY_SHARE; MONTH_COSTS_ONE_MONTH gives the same two roundings here: 258.87 → 259, 39.83 → 40.)
    const s = S({ ...ONE_MONTH(2), rateBps: 1, interestDueCycle: { kind: 'CALENDAR_MONTH_END' }, firstStubCycle: 'OWN_CYCLE' });
    const b = new Book();
    b.disburse('2026-07-05', 3_090_000n);
    expect(servicingDues(b.events, s, '2026-08-06').interestDuePaise).toBe(330n);
    b.pay('2026-08-06', { interest: 330n, penal: 0n, principal: 0n });
    const d = servicingDues(b.events, s, '2026-08-07', { partMonthAfterByDays: 'DAYS_KEPT_PLUS_MONTHLY_SHARE' });
    expect(servicingDues(b.events, s, '2026-08-07', { partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' }).interestDuePaise).toBe(299n);
    checkServicingInvariants(d.accrual);
    expect(d.accrual.breakdown.filter((l) => l.kind === 'INTEREST').map((l) => [l.from, l.to, l.amountPaise])).toEqual([
      ['2026-07-05', '2026-08-01', 278n], ['2026-08-01', '2026-08-06', 52n], ['2026-08-06', '2026-09-01', 259n], ['2026-09-01', '2026-09-05', 40n],
    ]);
    expect(d.interestDuePaise).toBe(299n);
  });
  it('both days charged: the top-up day was charged on the old principal, so the top-up counts from the next day', () => {
    // 1 → 31 Jan inclusive = 31 days = ₹3,100, settled from the top-up. 1 Feb → 2 Mar inclusive = 30 days on ₹1,50,000 = ₹4,500.
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    b.topUp('2026-01-31', 5_000_000n, { interest: 310_000n, penal: 0n }, KEEP);
    const d = servicingDues(b.events, S({ dayCount: 'BOTH_DAYS_CHARGED' }), '2026-03-02');
    expect(d.accrual.breakdown.filter((l) => l.kind === 'INTEREST').map((l) => [l.from, l.to, l.amountPaise])).toEqual([
      ['2026-01-01', '2026-02-01', 310_000n], ['2026-02-01', '2026-03-03', 450_000n],
    ]);
    expect(d.interestDuePaise).toBe(450_000n);
  });
  it('PER_STATEMENT to the rupee: paying the rounded statement settles the due (the < ₹1 left by rounding is not overdue)', () => {
    // ₹10,000 at 1% a month ÷ 30, due monthly on the loan day, no grace, penal 2% from the grace end. 1 Jan → 1 Feb =
    // 31 days = 10,333.33 paise, statement ₹103 (rounded once), paid on 1 Feb. As of 20 Feb: 19 more days = 6,333.33;
    // total 16,666.67 → ₹167 − ₹103 paid = ₹64 due; no penal, nothing overdue.
    const c = { ...MMGC_STANDARD_SCHEME_CHOICES, interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' as const }, allocationOrder: [...ORDER],
      rateBps: 100, roundingMode: 'RUPEE' as const, graceDays: 0, penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST' as const, penalStart: 'AFTER_INTEREST_DUE' as const };
    const b = new Book();
    b.disburse('2026-01-01', 1_000_000n);
    expect(servicingDues(b.events, S(c), '2026-02-01').interestDuePaise).toBe(10_300n);
    b.pay('2026-02-01', { interest: 10_300n, penal: 0n, principal: 0n });
    const d = servicingDues(b.events, S(c), '2026-02-20');
    checkServicingInvariants(d.accrual);
    expect([d.interestDuePaise, d.penalDuePaise, d.detail.overdue]).toEqual([6_400n, 0n, []]);
    expect(d.detail.items[0]).toMatchObject({ dueDate: '2026-02-01', status: 'PAID', paidOn: '2026-02-01' });
  });
  it('M-1: PER_STATEMENT excuses at most half a rounding unit (₹93 due: ₹92.50 paid counts as paid, ₹92.01 does not); rounded up: nothing', () => {
    // ₹9,000 at 1% a month ÷ 30, due monthly on the loan day, no grace: 1 Jan → 1 Feb = 31 days = ₹93.00 exactly.
    // Rounding to the rupee to the nearest can leave the statement at most 50 paise under the exact interest, so a due
    // short by ≤ 50 paise counts as paid; ₹0.99 short is overdue (it used to pass as "paid", under one unit).
    const c = { ...MMGC_STANDARD_SCHEME_CHOICES, allocationOrder: [...ORDER], rateBps: 100, roundingMode: 'RUPEE' as const, graceDays: 0,
      penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST' as const, penalStart: 'AFTER_INTEREST_DUE' as const };
    const statusAfter = (paid: bigint, over: Partial<SchemeConfigV2Input> = {}) => {
      const b = new Book();
      b.disburse('2026-01-01', 900_000n);
      b.pay('2026-02-01', { interest: paid, penal: 0n, principal: 0n });
      const d = servicingDues(b.events, S({ ...c, ...over }), '2026-02-20');
      checkServicingInvariants(d.accrual);
      return [d.detail.items[0]!.status, d.detail.overdue.length];
    };
    expect(statusAfter(9_300n)).toEqual(['PAID', 0]);
    expect(statusAfter(9_250n)).toEqual(['PAID', 0]);
    expect(statusAfter(9_249n)).toEqual(['OVERDUE', 1]);
    expect(statusAfter(9_201n)).toEqual(['OVERDUE', 1]);
    // Rounded up, the statement is never below the exact interest: any shortfall is unpaid.
    expect(statusAfter(9_299n, { roundingMode: 'RUPEE_UP', roundingTieBreak: null })).toEqual(['OVERDUE', 1]);
  });
  it('I-5: a top-up inside a part month already charged to its end keeps that line; the top-up has its own line (₹72.60 loan, ₹10 top-up)', () => {
    // 2% a month ÷ 30, per-line rounding to the rupee (half up), a part month of ≥ 1 day counts as full (by days to the
    // month end) on any settlement. ₹72.60 lent 1 Jan. Quote 11 Jan: 1 Jan → 1 Feb = 31 days on ₹72.60 = 7,260 × 2% ×
    // 31/30 = 150.04 paise → ₹2, settled from a ₹10 top-up (payout ₹8). On 12 Jan the 1 Jan → 1 Feb line stays ₹2 on
    // ₹72.60; the top-up's own line 11 Jan → 1 Feb = 1,000 × 2% × 21/30 = 14 paise → ₹0. Due ₹0 (it used to be split into
    // 48.4 → ₹0 + 115.64 → ₹1 = ₹1 < ₹2 settled: the loan was unreadable). From 1 Feb the ₹82.60 is one principal.
    const s = S({ rateBps: 200, roundingMode: 'RUPEE', monthCounting: 'CALENDAR_FROM_LOAN_DATE', partMonthAsFull: { thresholdDays: 1 },
      partMonthCharge: 'EXTEND_TO_MONTH_END_DAYS', partMonthAppliesOn: 'ANY_SETTLEMENT' });
    const b = new Book();
    b.disburse('2026-01-01', 7_260n);
    expect(servicingDues(b.events, s, '2026-01-11').interestDuePaise).toBe(200n);
    b.topUp('2026-01-11', 1_000n, { interest: 200n, penal: 0n }, KEEP);
    for (const asOf of ['2026-01-11', '2026-01-12', '2026-01-31']) {
      const d = servicingDues(b.events, s, asOf);
      checkServicingInvariants(d.accrual);
      expect([asOf, d.interestDuePaise]).toEqual([asOf, 0n]);
    }
    const d = servicingDues(b.events, s, '2026-01-12');
    expect(d.accrual.breakdown.filter((l) => l.kind === 'INTEREST').map((l) => [l.from, l.to, l.basePaise, l.amountPaise])).toEqual([
      ['2026-01-01', '2026-02-01', 7_260n, 200n], ['2026-01-11', '2026-02-01', 1_000n, 0n],
    ]);
    // 2 Feb: the month 1 Feb → 1 Mar (28 days) on ₹82.60 = 8,260 × 2% × 28/30 = 154.19 → ₹2.
    expect(servicingDues(b.events, s, '2026-02-02').interestDuePaise).toBe(200n);
  });
});

describe('closing: the amount to the day, minimum days, credit shown but never netted', () => {
  it('closed on 10 Jan with 15 minimum days: 9 days ₹900 + 6 more days ₹600; pay ₹1,01,500 → nothing owed, then or later', () => {
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    const s = S({ minimumDays: 15 });
    const q = settlementQuote(b.events, s, '2026-01-10', { customerCreditPaise: 50_000n });
    expect([q.principalPaise, q.interestDuePaise, q.minimumDaysPaise, q.amountToPayPaise]).toEqual([LAKH, 150_000n, 60_000n, 10_150_000n]);
    expect([q.customerCreditPaise, q.creditCouldCoverPaise]).toEqual([50_000n, 50_000n]);
    const plan = paymentPlan(q.amountToPayPaise, q, ORDER, { excessChoice: null });
    expect(plan.ok && plan.split).toEqual({ interestPaise: 150_000n, penalPaise: 0n, principalPaise: LAKH });
    b.pay('2026-01-10', { interest: 150_000n, penal: 0n, principal: LAKH });
    b.close('2026-01-10');
    for (const asOf of ['2026-01-10', '2026-06-30']) {
      const d = servicingDues(b.events, s, asOf);
      checkServicingInvariants(d.accrual);
      expect([d.totalPaise, d.detail.closedOn]).toEqual([0n, '2026-01-10']);
    }
    expect(() => settlementQuote(b.events, s, '2026-01-11', { customerCreditPaise: 0n })).toThrow(/already closed/);
    expect(() => accrue([...b.events, { ...b.events[1]!, seq: 4, id: uid(4) }], s, '2026-01-12')).toThrow(/closed/);
  });

  it('a credit adjustment recorded first lowers the amount to pay (an approved ADJUSTMENT_IN, not a netting)', () => {
    // ₹500 of credit applied to interest on 10 Jan: the quote is ₹1,01,000.
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    b.creditIn('2026-01-10', { interest: 50_000n, penal: 0n, principal: 0n });
    const q = settlementQuote(b.events, S({ minimumDays: 15 }), '2026-01-10', { customerCreditPaise: 0n });
    expect(q.amountToPayPaise).toBe(10_100_000n);
    expect(q.accrual.breakdown.at(-1)!.formula).toBe('Customer credit applied on 10 Jan 2026: interest ₹500, penal ₹0, principal ₹0');
  });
});

describe('top-up (MMGC 1.3: interest due is taken from the new amount)', () => {
  it('₹50,000 on 31 Jan settling ₹3,000 interest (payout ₹47,000); to 2 Mar 30 days on ₹1,50,000 = ₹4,500', () => {
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    b.topUp('2026-01-31', 5_000_000n, { interest: 300_000n, penal: 0n }, KEEP);
    const d = servicingDues(b.events, S(), '2026-03-02');
    checkServicingInvariants(d.accrual);
    expect([d.principalPaise, d.interestDuePaise]).toEqual([15_000_000n, 450_000n]);
    expect(d.accrual.breakdown.at(-1)!.formula).toBe('Interest taken from the top-up on 31 Jan 2026: interest ₹3,000, penal ₹0, principal ₹0');
    expect(eventColumnsFor('TOP_UP', b.events[1]!.payload)).toEqual({ principalPaise: 5_000_000n, interestPaise: 300_000n });
  });

  it('minimum days on the top-up amount (APPLY) vs not: closed 5 Feb, 15 minimum days', () => {
    // Charged: 1 Jan → 31 Jan ₹3,000 (settled at the top-up) + 31 Jan → 5 Feb 5 days on ₹1,50,000 = ₹750.
    // APPLY: the ₹50,000 runs at least to 15 Feb: 5 Feb → 15 Feb = 10 days on ₹50,000 = ₹500. Quote interest ₹1,250.
    // NOT_APPLY: ₹750. (The loan's own 15 days ended on 16 Jan.)
    for (const [rule, interest] of [['APPLY', 125_000n], ['NOT_APPLY', 75_000n]] as const) {
      const b = new Book();
      b.disburse('2026-01-01', LAKH);
      b.topUp('2026-01-31', 5_000_000n, { interest: 300_000n, penal: 0n }, { tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: rule });
      const q = settlementQuote(b.events, S({ minimumDays: 15 }), '2026-02-05', { customerCreditPaise: 0n });
      checkServicingInvariants(q.accrual);
      expect(q.interestDuePaise).toBe(interest);
    }
  });
  it('M-7: a top-up on the closing day (APPLY) has its own floor from the day it counts, not from the end of the loan’s floor', () => {
    // ₹1,00,000 lent 1 Jan, 15 minimum days; a ₹50,000 top-up on 5 Jan (nothing settled from it) and the closing quote that day.
    // Both days charged: 1 → 5 Jan = 5 days ₹500; the loan's floor to 16 Jan on ₹1,00,000 = 15 days ₹1,500 − ₹500 = ₹1,000;
    //   the top-up counts from 6 Jan (5 Jan was charged on the old principal): 6 → 20 Jan = 14 days × ₹50 = ₹700. ₹2,200
    //   (it used to start at 16 Jan: 4 days ₹200, ₹1,700).
    // Loan day charged, as-of day not: 1 → 5 Jan = 4 days ₹400; floor ₹1,500 − ₹400 = ₹1,100; the top-up from 5 Jan:
    //   5 → 20 Jan = 15 days × ₹50 = ₹750. ₹2,250.
    for (const [dayCount, interest] of [['BOTH_DAYS_CHARGED', 220_000n], ['LOAN_DAY_CHARGED_ASOF_NOT', 225_000n]] as const) {
      const b = new Book();
      b.disburse('2026-01-01', LAKH);
      b.topUp('2026-01-05', 5_000_000n, { interest: 0n, penal: 0n }, { tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'APPLY' });
      const q = settlementQuote(b.events, S({ minimumDays: 15, dayCount }), '2026-01-05', { customerCreditPaise: 0n });
      checkServicingInvariants(q.accrual);
      expect([dayCount, q.interestDuePaise]).toEqual([dayCount, interest]);
    }
  });

  it('tenure KEEP_MATURITY vs RESTART_FROM_TOPUP (60-day tenure, penal on the principal 7 days after it ends)', () => {
    // Tenure from 1 Jan ends 2 Mar; a restart on 1 Feb moves it to 2 Apr. As of 20 Mar: KEEP → penal 9 Mar → 20 Mar
    // (GRACE_END: from 2 Mar + 7) on ₹1,10,000 = 1,10,00,000 × 2% × 11/30 = 80,666.67 → 80,667; RESTART → none.
    const rules = { tenure: { unit: 'DAYS' as const, count: 60 }, graceDays: 7, penalRateBps: 200, penalBasis: 'PRINCIPAL' as const,
      penalStart: 'AFTER_TENURE_END' as const, penalFrom: 'GRACE_END' as const };
    for (const [tenure, penal, maturity] of [['KEEP_MATURITY', 80_667n, '2026-03-02'], ['RESTART_FROM_TOPUP', 0n, '2026-04-02']] as const) {
      const b = new Book();
      b.disburse('2026-01-01', LAKH);
      b.topUp('2026-02-01', 1_000_000n, { interest: 310_000n, penal: 0n }, { tenure, minimumDaysOnTopUp: 'NOT_APPLY' });
      const d = servicingDues(b.events, S(rules), '2026-03-20');
      expect([d.penalDuePaise, d.detail.maturity]).toEqual([penal, maturity]);
    }
  });

  it('eligibility: 3a eligible ₹1,50,000 − principal ₹1,00,000 = ₹50,000 at most; payout net of ₹2,000 interest + ₹100 penal', () => {
    const base = { eligibility: { eligible: true, eligiblePaise: 15_000_000n, reasons: [] }, metalValuePaise: 20_000_000n,
      dues: { principalPaise: LAKH, interestDuePaise: 200_000n, penalDuePaise: 10_000n, closed: false } };
    const max = topUpEligibility({ ...base, requestedPaise: null });
    expect([max.eligible, max.maxTopUpPaise, max.netPayoutPaise, max.newPrincipalPaise, max.ltvAfterBps]).toEqual([true, 5_000_000n, 4_790_000n, 15_000_000n, 7500]);
    expect(max.lines[3]).toBe('Top-up ₹50,000 − interest due ₹2,000 − penal due ₹100 = payout ₹47,900');
    // I-4 / MMGC question 3-S2: the one switch, as built (interest and penal); topUpDeduction is what the payout uses.
    expect(TOP_UP_SETTLES).toEqual(['INTEREST', 'PENAL']);
    expect(topUpDeduction(base.dues)).toEqual({ interestPaise: 200_000n, penalPaise: 10_000n });
    expect([max.settleInterestPaise, max.settlePenalPaise]).toEqual([200_000n, 10_000n]);
    expect(topUpEligibility({ ...base, requestedPaise: 6_000_000n }).reasons).toEqual(['ABOVE_MAXIMUM']);
    expect(topUpEligibility({ ...base, requestedPaise: 200_000n }).reasons).toEqual(['DUES_NOT_COVERED']);
    expect(topUpEligibility({ ...base, eligibility: { eligible: true, eligiblePaise: LAKH, reasons: [] }, requestedPaise: null }).reasons).toEqual(['NO_HEADROOM']);
    expect(topUpEligibility({ ...base, dues: { ...base.dues, closed: true }, requestedPaise: null }).reasons).toEqual(['LOAN_CLOSED']);
  });
});

describe('part release (MMGC 1.4: what is left stays within the scheme’s eligibility for the kept jewels)', () => {
  // Kept: 20 g of 916 at ₹6,000/g = ₹1,20,000; scheme ₹5,000/g (₹1,00,000) and 75% LTV (₹90,000) → eligible ₹90,000.
  const scheme: SchemeCandidate = { schemeId: uid(1), schemeVersion: 1, code: 'GL', name: 'Gold', active: false, bookable: true,
    config: cfg({ loanPerGramPaise: { '916': '500000' }, maxLtvBps: 7500 }) };
  const rates = [{ id: uid(2), purity: 916, rateDate: '2026-02-01', ratePaisePerGram: 600_000n }];
  const kept = [{ netMg: 20_000, purityPpt: 916 }];
  it('principal ₹1,00,000, interest due ₹3,000: repay ₹10,000, so pay ₹3,000 + ₹10,000 = ₹13,000; LTV after 75%', () => {
    const r = partReleaseRequirement({ kept, rates, scheme, dues: { principalPaise: LAKH, interestDuePaise: 300_000n, penalDuePaise: 0n }, order: ORDER });
    if (!r.ok) throw new Error('expected a requirement');
    expect([r.keptEligiblePaise, r.principalReductionPaise, r.requiredPaymentPaise, r.principalAfterPaise, r.ltvAfterBps])
      .toEqual([9_000_000n, 1_000_000n, 1_300_000n, 9_000_000n, 7500]);
    expect(r.split).toEqual({ interestPaise: 300_000n, penalPaise: 0n, principalPaise: 1_000_000n });
  });
  it('principal already within it: nothing to pay; nothing kept: a closure; kept gold below the scheme minimum: refused', () => {
    const r = partReleaseRequirement({ kept, rates, scheme, dues: { principalPaise: 8_000_000n, interestDuePaise: 300_000n, penalDuePaise: 0n }, order: ORDER });
    expect(r.ok && [r.principalReductionPaise, r.requiredPaymentPaise]).toEqual([0n, 0n]);
    expect(partReleaseRequirement({ kept: [], rates, scheme, dues: { principalPaise: LAKH, interestDuePaise: 0n, penalDuePaise: 0n }, order: ORDER }))
      .toEqual({ ok: false, reason: 'NOTHING_KEPT', schemeReasons: [] });
    const strict = { ...scheme, config: cfg({ minAmountPaise: 10_000_000n.toString() }) };
    expect(partReleaseRequirement({ kept, rates, scheme: strict, dues: { principalPaise: LAKH, interestDuePaise: 0n, penalDuePaise: 0n }, order: ORDER }))
      .toMatchObject({ ok: false, reason: 'KEPT_GOLD_NOT_ELIGIBLE', schemeReasons: ['BELOW_MIN_AMOUNT'] });
  });
  it('the PART_RELEASE event moves no money', () => {
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    b.partRelease('2026-01-31');
    expect(servicingDues(b.events, S(), '2026-03-02').totalPaise).toBe(LAKH + 600_000n);
  });
});

describe('renewal (MMGC 1.5: unpaid interest paid first, never capitalised; 1.6 new loan linked to the old)', () => {
  it('interest ₹3,000 due on 31 Jan; new scheme allows ₹1,20,000 → pay ₹3,000, carry ₹1,00,000; allows ₹95,000 → pay ₹8,000, carry ₹95,000', () => {
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    const ok = renewalRequirement(b.events, S(), '2026-01-31', { oldLoanClosingRules: 'NOT_APPLY', newEligibility: { eligible: true, eligiblePaise: 12_000_000n, reasons: [] }, metalValuePaise: 16_000_000n });
    expect([ok.ok, ok.requiredPaymentPaise, ok.carriedPrincipalPaise, ok.ltvAfterBps]).toEqual([true, 300_000n, LAKH, 6250]);
    const less = renewalRequirement(b.events, S(), '2026-01-31', { oldLoanClosingRules: 'NOT_APPLY', newEligibility: { eligible: true, eligiblePaise: 9_500_000n, reasons: [] }, metalValuePaise: 16_000_000n });
    expect([less.requiredPaymentPaise, less.carriedPrincipalPaise, less.split]).toEqual([800_000n, 9_500_000n, { interestPaise: 300_000n, penalPaise: 0n, principalPaise: 500_000n }]);
  });
  it('closing rules on the old loan (a required choice): 15 minimum days, renewed on 10 Jan → ₹1,500 with APPLY, ₹900 without', () => {
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    const elig = { eligible: true, eligiblePaise: 12_000_000n, reasons: [] };
    expect(renewalRequirement(b.events, S({ minimumDays: 15 }), '2026-01-10', { oldLoanClosingRules: 'APPLY', newEligibility: elig, metalValuePaise: 1n }).interestToPayPaise).toBe(150_000n);
    expect(renewalRequirement(b.events, S({ minimumDays: 15 }), '2026-01-10', { oldLoanClosingRules: 'NOT_APPLY', newEligibility: elig, metalValuePaise: 1n }).interestToPayPaise).toBe(90_000n);
  });
  it('the old loan: interest paid, principal carried OUT, closed → nothing owed; the new loan starts from its RENEWAL IN', () => {
    const old = new Book();
    old.disburse('2026-01-01', LAKH);
    old.pay('2026-01-31', { interest: 300_000n, penal: 0n, principal: 0n });
    old.renewal('2026-01-31', 'OUT', LAKH);
    old.close('2026-01-31', 'RENEWAL', 'NOT_APPLY');
    expect(servicingDues(old.events, S(), '2026-03-01').totalPaise).toBe(0n);
    const renewed = new Book();
    renewed.renewal('2026-01-31', 'IN', LAKH);
    // 31 Jan → 2 Mar = 30 days = ₹3,000.
    expect(servicingDues(renewed.events, S(), '2026-03-02').interestDuePaise).toBe(300_000n);
  });
  it('M-3: under both days charged the renewal day is charged once (OLD_LOAN_ONLY) or on both loans (BOTH_LOANS) — a required choice in the event', () => {
    // Old loan ₹1,00,000 from 1 Jan at 3% ÷ 30, both days charged: 1 → 31 Jan = 31 days = ₹3,100 (31 Jan included).
    // New loan from the renewal on 31 Jan, as of 10 Feb (both days charged): BOTH_LOANS 31 Jan → 10 Feb = 11 days = ₹1,100
    // (31 Jan charged again); OLD_LOAN_ONLY from 1 Feb = 10 days = ₹1,000.
    const s = S({ dayCount: 'BOTH_DAYS_CHARGED' });
    const old = new Book();
    old.disburse('2026-01-01', LAKH);
    expect(servicingDues(old.events, s, '2026-01-31').interestDuePaise).toBe(310_000n);
    for (const [rule, interest] of [['BOTH_LOANS', 110_000n], ['OLD_LOAN_ONLY', 100_000n]] as const) {
      const renewed = new Book();
      renewed.renewal('2026-01-31', 'IN', LAKH, rule);
      const d = servicingDues(renewed.events, s, '2026-02-10');
      checkServicingInvariants(d.accrual);
      expect([rule, d.interestDuePaise]).toEqual([rule, interest]);
    }
    // The loan day charged, the as-of day not: the old loan stops before 31 Jan, so the new loan charges it either way.
    for (const rule of ['BOTH_LOANS', 'OLD_LOAN_ONLY'] as const) {
      const renewed = new Book();
      renewed.renewal('2026-01-31', 'IN', LAKH, rule);
      expect(servicingDues(renewed.events, S(), '2026-02-10').interestDuePaise).toBe(100_000n);
    }
    // M2 I-18: the renewal day is charged on the OLD loan per the OLD scheme (recorded in the IN event), whatever the new
    // scheme's day count. Old "loan day charged, as-of not" (31 Jan not charged on it) + new "both days charged" under
    // OLD_LOAN_ONLY: the new loan charges 31 Jan → 10 Feb = 11 days = ₹1,100 (31 Jan charged exactly once, here).
    const mixedA = new Book();
    mixedA.renewal('2026-01-31', 'IN', LAKH, 'OLD_LOAN_ONLY', false);
    expect(servicingDues(mixedA.events, s, '2026-02-10').interestDuePaise).toBe(110_000n);
    // Old "both days charged" (31 Jan charged on it) + new "loan day charged, as-of not" under OLD_LOAN_ONLY: the new loan
    // starts 1 Feb → 9 days to 10 Feb (as-of day not charged) = ₹900 — 31 Jan is not charged twice.
    const mixedB = new Book();
    mixedB.renewal('2026-01-31', 'IN', LAKH, 'OLD_LOAN_ONLY', true);
    expect(servicingDues(mixedB.events, S(), '2026-02-10').interestDuePaise).toBe(90_000n);
    // BOTH_LOANS: the new loan charges 31 Jan whatever the old loan did.
    const both = new Book();
    both.renewal('2026-01-31', 'IN', LAKH, 'BOTH_LOANS', true);
    expect(servicingDues(both.events, S(), '2026-02-10').interestDuePaise).toBe(100_000n);
    // The choice is required on a renewed loan (IN) and absent on the old loan's OUT.
    const bad = new Book();
    bad.raw('RENEWAL', '2026-01-31', { direction: 'IN', requestId: uid(71), otherLoanId: uid(72), principalPaise: String(LAKH), renewalDayInterest: null },
      { principalPaise: LAKH, interestPaise: 0n });
    expect(() => servicingDues(bad.events, s, '2026-02-10')).toThrow(LoanEventError);
  });
});

describe('reversal: the reversed event is left out — re-derived, never patched', () => {
  it('a payment reversed on 15 Feb: as if it never happened (principal back from 31 Jan)', () => {
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    const p = b.pay('2026-01-31', { interest: 300_000n, penal: 0n, principal: 1_000_000n });
    b.reverse('2026-02-15', p);
    const plain = new Book();
    plain.disburse('2026-01-01', LAKH);
    expect(accrue(b.events, S(), '2026-03-02')).toEqual(accrue(plain.events, S(), '2026-03-02'));
  });
  it('refuses: reversing a disbursal, twice, an unknown event, a reversal before its event', () => {
    const b = new Book();
    const d0 = b.disburse('2026-01-01', LAKH);
    expect(() => accrue([...b.events, ...new Book().events], S(), '2026-02-01')).not.toThrow();
    const r1 = new Book();
    r1.disburse('2026-01-01', LAKH);
    r1.reverse('2026-01-05', d0);
    expect(() => accrue(r1.events, S(), '2026-02-01')).toThrow(/cannot be reversed/);
    const twice = new Book();
    twice.disburse('2026-01-01', LAKH);
    const p = twice.pay('2026-01-10', { interest: 90_000n, penal: 0n, principal: 0n });
    twice.reverse('2026-01-11', p);
    twice.reverse('2026-01-12', p);
    expect(() => accrue(twice.events, S(), '2026-02-01')).toThrow(/only once/);
    const unknown = new Book();
    unknown.disburse('2026-01-01', LAKH);
    unknown.raw('REVERSAL', '2026-01-05', { reversesEventId: uid(99), requestId: uid(98), reason: 'typo' }, { principalPaise: 0n, interestPaise: 0n });
    expect(() => accrue(unknown.events, S(), '2026-02-01')).toThrow(/does not have/);
    const early = new Book();
    early.disburse('2026-01-01', LAKH);
    const q = early.pay('2026-01-10', { interest: 90_000n, penal: 0n, principal: 0n });
    early.reverse('2026-01-09', q);
    expect(() => accrue(early.events, S(), '2026-02-01')).toThrow(/after the event it reverses/);
  });
  it('a top-up reversed: its principal and the interest it settled are both undone (60 days on ₹1,00,000 = ₹6,000 by 2 Mar)', () => {
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    const t = b.topUp('2026-01-31', 5_000_000n, { interest: 300_000n, penal: 0n }, KEEP);
    b.reverse('2026-02-05', t);
    const d = servicingDues(b.events, S(), '2026-03-02');
    checkServicingInvariants(d.accrual);
    expect([d.principalPaise, d.interestDuePaise]).toEqual([LAKH, 600_000n]);
  });
  it('a closure reversed (recorded by mistake): the loan is open again and takes later events; without the reversal it refuses them', () => {
    // ₹3,000 interest paid on 31 Jan, the loan wrongly closed the same day, the closure reversed on 5 Feb.
    // 31 Jan → 2 Mar = 30 days on ₹1,00,000 = ₹3,000, paid on 2 Mar → nothing due but the principal.
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    b.pay('2026-01-31', { interest: 300_000n, penal: 0n, principal: 0n });
    const c = b.close('2026-01-31');
    expect(servicingDues(b.events, S(), '2026-03-02').totalPaise).toBe(LAKH);
    const withoutReversal = [...b.events];
    b.reverse('2026-02-05', c);
    expect(servicingDues(b.events, S(), '2026-03-02')).toMatchObject({ principalPaise: LAKH, interestDuePaise: 300_000n });
    b.pay('2026-03-02', { interest: 300_000n, penal: 0n, principal: 0n });
    const d = servicingDues(b.events, S(), '2026-03-02');
    checkServicingInvariants(d.accrual);
    expect([d.principalPaise, d.interestDuePaise, d.detail.closedOn]).toEqual([LAKH, 0n, null]);
    expect(() => accrue([...withoutReversal, { ...b.events.at(-1)!, seq: 4 }], S(), '2026-03-02')).toThrow(/closed/);
  });
});

describe('adjustments and imported loans (MMGC 5.1)', () => {
  it('I-3: an imported loan (₹80,000 + ₹1,000 pending as of 1 Nov) corrected on 10 Nov (+₹20,000 principal, +₹500 pending interest): ₹4,400 by 1 Dec', () => {
    // The engine computes the interest on the ₹20,000 since the import (PDF §10.2: never by hand); the rule is when it is due.
    // Interest from 2 Nov (5.1). CATCH_UP_DUE_ON_CORRECTION_DATE: 2 Nov → 10 Nov on ₹80,000 = 8 × ₹80 = ₹640; catch-up on the
    // ₹20,000 for the same 8 days = 8 × ₹20 = ₹160, due 10 Nov; 10 Nov → 1 Dec on ₹1,00,000 = 21 × ₹100 = ₹2,100.
    // ₹1,000 + ₹500 + ₹160 + ₹640 + ₹2,100 = ₹4,400. REDERIVED_FROM_IMPORT: 2 Nov → 1 Dec on ₹1,00,000 = 29 × ₹100 = ₹2,900;
    // ₹1,000 + ₹500 + ₹2,900 = ₹4,400 (same total; the ₹160 sits in the interest due instead).
    const o = { openingAnchor: { kind: 'AS_OF_DATE' as const } };
    const book = (rule: 'CATCH_UP_DUE_ON_CORRECTION_DATE' | 'REDERIVED_FROM_IMPORT') => {
      const b = new Book();
      b.opening('2026-11-01', 8_000_000n, 100_000n);
      b.correctOut('2026-11-10', 2_000_000n, 50_000n, rule);
      return b;
    };
    const catchUp = servicingDues(book('CATCH_UP_DUE_ON_CORRECTION_DATE').events, S(), '2026-12-01', o);
    checkServicingInvariants(catchUp.accrual);
    expect([catchUp.principalPaise, catchUp.interestDuePaise]).toEqual([LAKH, 440_000n]);
    expect(catchUp.detail.items.map((i) => [i.kind, i.dueDate, i.amountPaise])).toEqual([
      ['OPENING_INTEREST', '2026-11-01', 100_000n], ['ADDED_INTEREST', '2026-11-10', 50_000n], ['ADDED_INTEREST', '2026-11-10', 16_000n],
      ['INTEREST', '2027-11-01', 274_000n],
    ]);
    expect(catchUp.accrual.breakdown.some((l) => l.formula.startsWith('Interest on the ₹20,000 added to the opening principal on 10 Nov 2026'))).toBe(true);
    const rederived = servicingDues(book('REDERIVED_FROM_IMPORT').events, S(), '2026-12-01', o);
    checkServicingInvariants(rederived.accrual);
    expect([rederived.principalPaise, rederived.interestDuePaise]).toEqual([LAKH, 440_000n]);
    expect(rederived.detail.items.map((i) => [i.kind, i.amountPaise])).toEqual([['OPENING_INTEREST', 100_000n], ['ADDED_INTEREST', 50_000n], ['INTEREST', 290_000n]]);
    // Before the correction is recorded, neither rule shows it: 9 Nov = ₹1,000 + 7 × ₹80 = ₹1,560 on ₹80,000.
    for (const r of ['CATCH_UP_DUE_ON_CORRECTION_DATE', 'REDERIVED_FROM_IMPORT'] as const) {
      const early = servicingDues(book(r).events, S(), '2026-11-09', o);
      expect([early.principalPaise, early.interestDuePaise]).toEqual([8_000_000n, 156_000n]);
    }
    // loanBalance (360, list, loan page) shows the same figures (3a I3); without the anchor it cannot derive them.
    const input = { source: 'IMPORT' as const, loanDate: null, scheme: S(), events: book('CATCH_UP_DUE_ON_CORRECTION_DATE').events };
    expect(loanBalance({ ...input, openingAnchor: 'AS_OF_DATE' }, '2026-12-01')).toMatchObject({ kind: 'ACCRUED', balance: { principalPaise: LAKH, interestPaise: 440_000n } });
    expect(loanBalance({ ...input, openingAnchor: null }, '2026-12-01')).toMatchObject({ kind: 'UNREADABLE', problem: 'EVENTS' });
  });
  it('I-3: an opening balance that was too high, corrected down on 10 Nov (−₹5,000 principal, −₹200 pending interest): ₹2,975 by 1 Dec', () => {
    // CATCH_UP: 2 Nov → 10 Nov on ₹80,000 = ₹640 (as charged); 10 Nov → 1 Dec on ₹75,000 = 21 × ₹75 = ₹1,575; the interest on
    // the ₹5,000 for 2 Nov → 10 Nov = 8 × ₹5 = ₹40 is credited on 10 Nov. ₹1,000 + ₹640 + ₹1,575 − ₹200 − ₹40 = ₹2,975.
    // REDERIVED: 2 Nov → 1 Dec on ₹75,000 = 29 × ₹75 = ₹2,175; ₹1,000 + ₹2,175 − ₹200 = ₹2,975.
    const o = { openingAnchor: { kind: 'AS_OF_DATE' as const } };
    for (const [rule, paid] of [['CATCH_UP_DUE_ON_CORRECTION_DATE', 24_000n], ['REDERIVED_FROM_IMPORT', 20_000n]] as const) {
      const b = new Book();
      b.opening('2026-11-01', 8_000_000n, 100_000n);
      b.correctIn('2026-11-10', { interest: 20_000n, penal: 0n, principal: 500_000n }, rule);
      const d = servicingDues(b.events, S(), '2026-12-01', o);
      checkServicingInvariants(d.accrual);
      expect([rule, d.principalPaise, d.interestDuePaise, d.detail.interestPaidPaise]).toEqual([rule, 7_500_000n, 297_500n, paid]);
    }
    const b = new Book();
    b.opening('2026-11-01', 8_000_000n, 100_000n);
    b.correctIn('2026-11-10', { interest: 20_000n, penal: 0n, principal: 500_000n }, 'CATCH_UP_DUE_ON_CORRECTION_DATE');
    const lines = servicingDues(b.events, S(), '2026-12-01', o).accrual.breakdown.map((l) => l.formula);
    expect(lines).toContain('Opening balance corrected on 10 Nov 2026: interest ₹200, penal ₹0, principal ₹5,000');
    expect(lines.some((f) => f.startsWith('Interest on the ₹5,000 taken off the opening principal') && f.includes('= ₹40'))).toBe(true);
  });
  it('I-3: the rule decides whether a correction makes a past due short (penal from its date) or adds a catch-up due now (no penal)', () => {
    // Imported 1 Nov: ₹80,000, nothing pending; dues every 30 days from the import, 7 grace days, penal 2% a month on
    // overdue interest after the grace days. Due 1 Dec: 2 Nov → 1 Dec = 29 × ₹80 = ₹2,320, paid on time. On 20 Dec the
    // principal is corrected +₹20,000. As of 31 Dec:
    // CATCH_UP: ₹20,000 × 48 days (2 Nov → 20 Dec) = ₹960 due 20 Dec, no penal; 1 Dec → 20 Dec on ₹80,000 = ₹1,520 +
    //   20 Dec → 31 Dec on ₹1,00,000 = ₹1,100. Due ₹3,580, penal ₹0, the 1 Dec due stays paid.
    // REDERIVED: the 1 Dec due becomes 29 × ₹100 = ₹2,900, ₹580 short → overdue; penal 8 Dec → 31 Dec = 23 days on ₹580 =
    //   58,000 × 2% × 23/30 = 889.33 → ₹8.89. 1 Dec → 31 Dec = ₹3,000. Due ₹580 + ₹3,000 = ₹3,580, penal ₹8.89.
    const o = { openingAnchor: { kind: 'AS_OF_DATE' as const } };
    const run = (rule: 'CATCH_UP_DUE_ON_CORRECTION_DATE' | 'REDERIVED_FROM_IMPORT') => {
      const b = new Book();
      b.opening('2026-11-01', 8_000_000n, 0n);
      b.pay('2026-12-01', { interest: 232_000n, penal: 0n, principal: 0n });
      b.correctOut('2026-12-20', 2_000_000n, 0n, rule);
      const d = servicingDues(b.events, S(PENAL), '2026-12-31', o);
      checkServicingInvariants(d.accrual);
      return [d.interestDuePaise, d.penalDuePaise, d.detail.items[0]!.status, d.detail.overdue.length];
    };
    expect(run('CATCH_UP_DUE_ON_CORRECTION_DATE')).toEqual([358_000n, 0n, 'PAID', 0]);
    expect(run('REDERIVED_FROM_IMPORT')).toEqual([358_000n, 889n, 'OVERDUE', 1]);
  });
  it('a top-up on the import day never re-prices what that day already charged (a part month counted as full on any settlement)', () => {
    // Imported as of 1 Nov (₹80,000 + ₹1,000 pending), months counted from the original loan date 15 Oct; a part month of
    // at least 1 day counts as one month at the monthly rate on any settlement. As of 1 Nov the month 15 Oct → 15 Nov
    // (31 days) counts as full, charged from 2 Nov (5.1): ₹80,000 × 3% × 13/31 = ₹1,006.4516 → ₹1,006.45. Due ₹2,006.45.
    // A ₹20,000 top-up that day settles ₹2,006.45: nothing is due after it that day (the top-up runs from 2 Nov, so its
    // interest is charged as the days pass). By 15 Nov: 13/31 of a month on ₹1,00,000 = ₹1,258.06 − ₹1,006.45 = ₹251.61.
    const s = S({ partMonthAsFull: { thresholdDays: 1 }, partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', partMonthAppliesOn: 'ANY_SETTLEMENT',
      monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
    const o = { openingAnchor: { kind: 'ORIGINAL_LOAN_DATE' as const, loanDate: '2026-10-15' } };
    const b = new Book();
    b.opening('2026-11-01', 8_000_000n, 100_000n);
    const before = servicingDues(b.events, s, '2026-11-01', o);
    expect(before.interestDuePaise).toBe(200_645n);
    b.topUp('2026-11-01', 2_000_000n, { interest: 200_645n, penal: 0n }, KEEP);
    const after = servicingDues(b.events, s, '2026-11-01', o);
    checkServicingInvariants(after.accrual);
    expect([after.principalPaise, after.interestDuePaise]).toEqual([LAKH, 0n]);
    expect(servicingDues(b.events, s, '2026-11-15', o).interestDuePaise).toBe(25_161n);
  });
});

describe('the payment plan (MMGC 1.1 interest → penal → principal; 1.2 the customer chooses what happens to extra money)', () => {
  const dues = { interestDuePaise: 300_000n, penalDuePaise: 20_000n, principalPaise: LAKH };
  it('₹5,000 against ₹3,000 interest + ₹200 penal: interest ₹3,000, penal ₹200, principal ₹1,800', () => {
    const p = paymentPlan(500_000n, dues, ORDER, { excessChoice: null });
    expect(p.ok && p.split).toEqual({ interestPaise: 300_000n, penalPaise: 20_000n, principalPaise: 180_000n });
    expect(p.ok && p.lines.map((l) => l.text)).toEqual([
      'Interest: due ₹3,000, paid ₹3,000, left ₹0', 'Penal: due ₹200, paid ₹200, left ₹0', 'Principal: due ₹1,00,000, paid ₹1,800, left ₹98,200',
    ]);
  });
  it('₹1,10,000 is ₹6,800 more than owed: refused until the customer chooses; then held as credit or refunded', () => {
    expect(paymentPlan(11_000_000n, dues, ORDER, { excessChoice: null })).toMatchObject({ ok: false, reason: 'EXCESS_CHOICE_REQUIRED', excessPaise: 680_000n });
    const p = paymentPlan(11_000_000n, dues, ORDER, { excessChoice: 'REFUND' });
    if (!p.ok) throw new Error('expected a plan');
    expect([p.excessPaise, p.excessHandling, p.lines.at(-1)!.text]).toEqual([680_000n, 'REFUND', 'Extra ₹6,800: refunded to the customer (two-person payout)']);
    const ev = paymentEventFrom(p, { paymentId: uid(1), mode: 'UPI' });
    expect(paymentPayloadSchema.parse(ev.payload)).toEqual(ev.payload);
    expect([ev.principalPaise, ev.interestPaise]).toEqual([LAKH, 300_000n]);
  });
});

describe('repayment history (policies: no overdue in the last N months)', () => {
  // Due ₹3,000 on 31 Jan paid on 20 Feb (overdue 8 Feb → 19 Feb); due 2 Mar paid on its due date.
  const b = new Book();
  b.disburse('2026-01-01', LAKH);
  b.pay('2026-02-20', { interest: 300_000n, penal: 0n, principal: 0n });
  b.pay('2026-03-02', { interest: 300_000n, penal: 0n, principal: 0n });
  it('one month back from 1 Mar covers the late payment; from 25 Mar it does not', () => {
    const s = S(PENAL);
    const h1 = repaymentHistory(b.events, s, '2026-03-01', 1);
    expect([h1.windowFrom, h1.clean, h1.overdueInWindow.length, h1.currentlyOverdue]).toEqual(['2026-02-01', false, 1, false]);
    const h2 = repaymentHistory(b.events, s, '2026-03-25', 1);
    expect([h2.windowFrom, h2.clean, h2.coversWholeWindow, h2.historyFrom]).toEqual(['2026-02-25', true, true, '2026-01-01']);
    expect(repaymentHistory(b.events, s, '2026-03-25', 6).coversWholeWindow).toBe(false);
  });
});

describe('refusals and records', () => {
  it('a fee charge on a gold loan, a bad payload, columns that disagree with the payload, an event before the loan', () => {
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    const fee = [...b.events, { seq: 2, id: uid(2), kind: 'FEE_CHARGE' as const, eventDate: '2026-01-05', principalPaise: 0n, interestPaise: 0n,
      payload: { feeKind: 'LATE', amountPaise: '100', instalmentNo: 1 } }];
    expect(() => accrue(fee, S(), '2026-02-01')).toThrow(/EMI loans only/);
    const p = new Book();
    p.disburse('2026-01-01', LAKH);
    const pay = p.pay('2026-01-10', { interest: 90_000n, penal: 0n, principal: 0n });
    expect(() => accrue([p.events[0]!, { ...pay, interestPaise: 1n }], S(), '2026-02-01')).toThrow(LoanEventError);
    expect(() => accrue([p.events[0]!, { ...pay, eventDate: '2025-12-31' }], S(), '2026-02-01')).toThrow(/before the loan started/);
  });
  it('more interest settled than ever charged is refused (e.g. a payment recorded against the wrong date)', () => {
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    b.pay('2026-01-10', { interest: 1_000_000n, penal: 0n, principal: 0n });
    expect(() => accrue(b.events, S(), '2026-01-10')).toThrow(/More interest was settled/);
  });
  it('interestToRecognise is the difference (3a money M-7)', () => {
    expect(interestToRecognise(450_000n, 300_000n)).toBe(150_000n);
    expect(interestToRecognise(100n, 300n)).toBe(-200n);
  });
  it('the provisional standard scheme choices (answers 3.1–3.6, 1.1) make a valid scheme with the MD’s own numbers', () => {
    const c = cfg({ ...MMGC_STANDARD_SCHEME_CHOICES, interestDueCycle: { ...MMGC_STANDARD_SCHEME_CHOICES.interestDueCycle }, allocationOrder: [...MMGC_STANDARD_SCHEME_CHOICES.allocationOrder],
      penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE', roundingMode: 'RUPEE' });
    expect([c.penalFrom, c.roundingApplies, c.roundingTieBreak, c.monthCounting]).toEqual(['GRACE_END', 'PER_STATEMENT', 'HALF_EVEN', 'CALENDAR_FROM_LOAN_DATE']);
    expect(topUpRulesSchema.safeParse({}).success).toBe(false);
  });
});

describe('final review m-G3: a top-up split line (I-5) is priced as its own part month', () => {
  const ONE_MONTH = (threshold: number) => ({ monthCounting: 'CALENDAR_FROM_LOAN_DATE' as const, partMonthAsFull: { thresholdDays: threshold },
    partMonthAppliesOn: 'ANY_SETTLEMENT' as const, partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE' as const });
  it('₹50,000 added on 20 Jan after interest paid by days on 11 Jan (MONTH_COSTS_ONE_MONTH): 12/31 × ₹1,500 = ₹580.65, no by-days discount', () => {
    const s = S({ ...ONE_MONTH(15), partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' });
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    b.pay('2026-01-11', { interest: 100_000n, penal: 0n, principal: 0n });
    const before = servicingDues(b.events, s, '2026-01-20');
    b.topUp('2026-01-20', 5_000_000n, { interest: before.interestDuePaise, penal: 0n }, KEEP); // the principal grows by ₹50,000
    const d = servicingDues(b.events, s, '2026-01-21');
    const split = d.accrual.breakdown.find((l) => l.formula.startsWith('On the ₹50,000 added on 20 Jan 2026'));
    expect(split?.amountPaise).toBe(58_065n);
  });
});

describe('final review m-G1 / m-G2: over-settlement is never hidden; a catch-up credit is priced from the one rounded total', () => {
  it('m-G1: interest over-settled by ₹30 while ₹50 penal is due → refused, not folded into the penal', () => {
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    const s = S();
    const d = servicingDues(b.events, s, '2026-01-21');
    b.pay('2026-01-21', { interest: d.interestDuePaise + 3_000n, penal: 0n, principal: 0n });
    expect(() => servicingDues(b.events, s, '2026-01-21')).toThrow(/More interest was settled/);
  });
  it('m-G2: rounding to the rupee once, CATCH_UP and REDERIVED give the same interest for a correction with paise per day', () => {
    const o = { openingAnchor: { kind: 'AS_OF_DATE' as const } };
    const s = S({ roundingMode: 'RUPEE', roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_STATEMENT' });
    const due = (rule: 'CATCH_UP_DUE_ON_CORRECTION_DATE' | 'REDERIVED_FROM_IMPORT') => {
      const b = new Book();
      b.opening('2026-11-01', 8_000_000n, 100_000n);
      b.correctIn('2026-11-10', { interest: 0n, penal: 0n, principal: 2_000_037n }, rule);
      return servicingDues(b.events, s, '2026-12-01', o).interestDuePaise;
    };
    expect(due('CATCH_UP_DUE_ON_CORRECTION_DATE')).toBe(due('REDERIVED_FROM_IMPORT'));
  });
});

describe('final review C-1: why a back-dated payment is refused before a later one', () => {
  it('planned on its own date (it cannot see a later payment), it settles the same interest twice → the loan is unreadable', () => {
    const s = S();
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    const mar = servicingDues(b.events, s, '2026-03-01');
    b.pay('2026-03-01', { interest: mar.interestDuePaise, penal: 0n, principal: 0n });
    const feb = servicingDues(b.events.slice(0, 1), s, '2026-02-15');
    expect(feb.interestDuePaise).toBeGreaterThan(0n);
    b.pay('2026-02-15', { interest: feb.interestDuePaise, penal: 0n, principal: 0n });
    expect(() => servicingDues(b.events, s, '2026-03-02')).toThrow(LoanEventError);
  });
});
