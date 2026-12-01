// Hand-computed worked examples for the 3b servicing engine (arithmetic in the comments). Unless a test says otherwise:
// ₹1,00,000 lent on 1 Jan 2026 at 3% a month ÷ 30 (₹100 a day per lakh), loan day charged and the as-of day not, per-line
// rounding to the paisa (half up), no penal, no minimum days.
import { describe, expect, it } from 'vitest';
import { LAKH, cfg, stored } from '../test/interest-helpers';
import { Book, KEEP, checkServicingInvariants, uid } from '../test/servicing-helpers';
import { accrue } from './interest';
import { LoanEventError } from './loan-balance';
import { loanBalance } from './loan-figures';
import type { SchemeConfigV2Input } from './scheme-v2';
import type { SchemeCandidate } from './appraisal';
import {
  interestToRecognise, partReleaseRequirement, paymentEventFrom, paymentPlan, renewalRequirement, repaymentHistory, servicingDues, settlementQuote,
  topUpEligibility,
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
  it('days charged by days before their month counted as full keep that price', () => {
    // Threshold 10. Paid 20 Feb (5 days into the month: not yet a part month): 36 × ₹100 = ₹3,600 interest + ₹90,000
    // principal. As of 1 Mar (14 days in: one month at ÷ 28 a day): 15 Jan → 20 Feb stays by days on ₹1,00,000, the one
    // line it was charged as = ₹3,600; 20 Feb → 15 Mar on ₹10,000 = 10,00,000 × 3% × 23/28 = 24,642.86 → 24,643.
    const b = new Book();
    b.disburse('2026-01-15', LAKH);
    b.pay('2026-02-20', { interest: 360_000n, penal: 0n, principal: 9_000_000n });
    const d = servicingDues(b.events, S(ONE_MONTH(10)), '2026-03-01');
    checkServicingInvariants(d.accrual);
    expect(d.accrual.breakdown.filter((l) => l.kind === 'INTEREST').map((l) => [l.from, l.to, l.amountPaise])).toEqual([
      ['2026-01-15', '2026-02-20', 360_000n], ['2026-02-20', '2026-03-15', 24_643n],
    ]);
    expect(d.interestDuePaise).toBe(24_643n);
  });
  it('per-line rounding: days charged by days keep the line they were rounded in when their month later counts as full', () => {
    // ₹30,900 from 5 Jul 2026 at 0.01% a month ÷ 30 = 10.3 paise a day; dues at each month end; threshold 2 days.
    // As of 6 Aug (1 day into the month from 5 Aug: not a part month yet): 5 Jul → 1 Aug 27 days = 278.1 → 278 paise;
    // 1 Aug → 6 Aug 5 days = 51.5 → 52 (half up). ₹3.30 charged and paid that day.
    // As of 7 Aug (2 days in: one month at ÷ 31 a day): 1 Aug → 6 Aug stays the one line of 52 — split at 5 Aug it would
    // be 41.2 → 41 + 10.3 → 10 = 51, a paisa less than the ledger already recognised; 6 Aug → 5 Sep at 309 paise a month
    // ÷ 31, split at the 1 Sep due date: 26/31 = 259.16 → 259 and 4/31 = 39.87 → 40. Due 278 + 52 + 259 + 40 − 330 = 299.
    const s = S({ ...ONE_MONTH(2), rateBps: 1, interestDueCycle: { kind: 'CALENDAR_MONTH_END' }, firstStubCycle: 'OWN_CYCLE' });
    const b = new Book();
    b.disburse('2026-07-05', 3_090_000n);
    expect(servicingDues(b.events, s, '2026-08-06').interestDuePaise).toBe(330n);
    b.pay('2026-08-06', { interest: 330n, penal: 0n, principal: 0n });
    const d = servicingDues(b.events, s, '2026-08-07');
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
  it('an imported loan (₹80,000 + ₹1,000 pending as of 1 Nov) corrected on 10 Nov (+₹20,000 principal, +₹500 interest): ₹4,240 by 1 Dec', () => {
    // Interest from 2 Nov (5.1): 2 Nov → 10 Nov = 8 days on ₹80,000 at ₹80 a day = ₹640; 10 Nov → 1 Dec = 21 days on
    // ₹1,00,000 = ₹2,100. ₹1,000 pending + ₹500 added + ₹640 + ₹2,100 = ₹4,240.
    const b = new Book();
    b.opening('2026-11-01', 8_000_000n, 100_000n);
    b.correctOut('2026-11-10', 2_000_000n, 50_000n);
    const d = servicingDues(b.events, S(), '2026-12-01', { openingAnchor: { kind: 'AS_OF_DATE' } });
    checkServicingInvariants(d.accrual);
    expect([d.principalPaise, d.interestDuePaise]).toEqual([LAKH, 424_000n]);
    expect(d.detail.items.map((i) => [i.kind, i.dueDate, i.amountPaise])).toEqual([
      ['OPENING_INTEREST', '2026-11-01', 100_000n], ['ADDED_INTEREST', '2026-11-10', 50_000n], ['INTEREST', '2027-11-01', 274_000n],
    ]);
    // loanBalance (360, list, loan page) shows the same figures (3a I3); without the anchor it cannot derive them.
    const input = { source: 'IMPORT' as const, loanDate: null, scheme: S(), events: b.events };
    expect(loanBalance({ ...input, openingAnchor: 'AS_OF_DATE' }, '2026-12-01')).toMatchObject({ kind: 'ACCRUED', balance: { principalPaise: LAKH, interestPaise: 424_000n } });
    expect(loanBalance({ ...input, openingAnchor: null }, '2026-12-01')).toMatchObject({ kind: 'UNREADABLE', problem: 'EVENTS' });
  });
  it('an imported opening balance that was too high, corrected down on 10 Nov (−₹5,000 principal, −₹200 interest): ₹3,015 by 1 Dec', () => {
    // Interest from 2 Nov (5.1): 2 Nov → 10 Nov = 8 days at ₹80 a day = ₹640; 10 Nov → 1 Dec = 21 days on ₹75,000 at ₹75 a
    // day = ₹1,575. ₹1,000 pending + ₹640 + ₹1,575 − ₹200 corrected = ₹3,015.
    const b = new Book();
    b.opening('2026-11-01', 8_000_000n, 100_000n);
    b.raw('ADJUSTMENT_IN', '2026-11-10', {
      reason: 'OPENING_CORRECTION', requestId: uid(61), creditEntryId: null, split: { interestPaise: '20000', penalPaise: '0', principalPaise: '500000' },
    }, { principalPaise: 500_000n, interestPaise: 20_000n });
    const d = servicingDues(b.events, S(), '2026-12-01', { openingAnchor: { kind: 'AS_OF_DATE' } });
    checkServicingInvariants(d.accrual);
    expect([d.principalPaise, d.interestDuePaise]).toEqual([7_500_000n, 301_500n]);
    expect(d.accrual.breakdown.at(-1)!.formula).toBe('Opening balance corrected on 10 Nov 2026: interest ₹200, penal ₹0, principal ₹5,000');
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
  it('MMGC standard scheme choices (answers 3.1–3.6, 1.1) make a valid scheme with the MD’s own numbers', () => {
    const c = cfg({ ...MMGC_STANDARD_SCHEME_CHOICES, interestDueCycle: { ...MMGC_STANDARD_SCHEME_CHOICES.interestDueCycle }, allocationOrder: [...MMGC_STANDARD_SCHEME_CHOICES.allocationOrder],
      penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE', roundingMode: 'RUPEE' });
    expect([c.penalFrom, c.roundingApplies, c.roundingTieBreak, c.monthCounting]).toEqual(['GRACE_END', 'PER_STATEMENT', 'HALF_EVEN', 'CALENDAR_FROM_LOAN_DATE']);
    expect(topUpRulesSchema.safeParse({}).success).toBe(false);
  });
});
