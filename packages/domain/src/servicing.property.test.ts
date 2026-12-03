/** Property tests for the 3b servicing engine (fast-check). Worked examples with the arithmetic: servicing.examples.test.ts. */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbConfig, arbStart } from '../test/arb-scheme';
import { stored } from '../test/interest-helpers';
import { Book, KEEP, checkServicingInvariants } from '../test/servicing-helpers';
import { accrue } from './interest';
import { dayNo, isoOf } from './interest-math';
import { loanBalance } from './loan-figures';
import { ROUNDING_MODES } from './money';
import {
  ALLOCATION_BUCKETS, ROUNDING_SCOPES, missingSchemeRules, monthCountingApplies, needsPartMonthAfterByDays, schemeConfigV2Schema, type SchemeConfigV2,
} from './scheme-v2';
import { interestToRecognise, paymentPlan, renewalRequirement, repaymentHistory, servicingDues, settlementQuote, type ServicingOptions } from './servicing';
import {
  CLOSING_RULES, OPENING_CORRECTION_INTEREST_RULES, PART_MONTH_AFTER_BY_DAYS_RULES, TOP_UP_MINIMUM_DAYS_RULES, TOP_UP_TENURE_RULES, type TopUpRules,
} from './servicing-events';
import { LoanEventError, type LoanEventLike } from './loan-balance';

fc.configureGlobal({ numRuns: Number(process.env.FC_RUNS ?? 100) });

const ACTIONS = ['PAY', 'PAY', 'PAY', 'CREDIT', 'TOPUP', 'RELEASE', 'NOTHING'] as const;
const arbStep = fc.record({
  gap: fc.integer({ min: 0, max: 75 }),
  action: fc.constantFrom(...ACTIONS),
  /** Share of the total due paid, in thousandths. */
  share: fc.integer({ min: 0, max: 1_000 }),
  extra: fc.bigInt({ min: 0n, max: 2_000_000n }),
  rules: fc.record({ tenure: fc.constantFrom(...TOP_UP_TENURE_RULES), minimumDaysOnTopUp: fc.constantFrom(...TOP_UP_MINIMUM_DAYS_RULES) }),
});
/** Any scheme, with any allocation order. */
const arbScheme = fc.tuple(arbConfig, fc.shuffledSubarray([...ALLOCATION_BUCKETS], { minLength: 3, maxLength: 3 }))
  .map(([c, order]) => schemeConfigV2Schema.parse({ ...c, allocationOrder: order }));
/**
 * An imported loan (OPENING_BALANCE: the sheet's principal + pending interest as of `start`; MMGC 5.1 interest from the
 * next day), counted from its as-of date or from an original loan date `back` days earlier. null: a native disbursal.
 */
const arbImported = fc.option(fc.record({
  interest: fc.bigInt({ min: 0n, max: 50_000_000n }),
  anchor: fc.constantFrom('AS_OF_DATE' as const, 'ORIGINAL_LOAN_DATE' as const),
  back: fc.integer({ min: 0, max: 400 }),
}), { nil: null, freq: 3 });
const arbLoan = fc.record({
  c: arbScheme, start: arbStart, p: fc.bigInt({ min: 100n, max: 1_000_000_000n }),
  steps: fc.array(arbStep, { minLength: 1, maxLength: 6 }), endGap: fc.integer({ min: 0, max: 120 }), imported: arbImported,
  /** I-2: the scheme rule (TBC) a loan may need; both are exercised. */
  partMonthAfterByDays: fc.constantFrom(...PART_MONTH_AFTER_BY_DAYS_RULES),
});
type Step = typeof arbStep extends fc.Arbitrary<infer S> ? S : never;
type Imported = NonNullable<typeof arbImported extends fc.Arbitrary<infer I> ? I : never>;
type Loan = {
  c: SchemeConfigV2; start: string; p: bigint; steps: Step[]; endGap: number; imported: Imported | null;
  partMonthAfterByDays: (typeof PART_MONTH_AFTER_BY_DAYS_RULES)[number];
  /** Review C1: production passes no engine option — the rule comes from the scheme only. */
  schemeRuleOnly?: true;
};

/** The engine options of the loan (an imported loan's opening anchor; the I-2 rule unless it is the scheme's only). */
const optsOf = (r: Loan): ServicingOptions => ({
  ...(r.schemeRuleOnly ? {} : { partMonthAfterByDays: r.partMonthAfterByDays }),
  ...(r.imported === null ? {}
    : { openingAnchor: r.imported.anchor === 'AS_OF_DATE' ? { kind: 'AS_OF_DATE' } : { kind: 'ORIGINAL_LOAN_DATE', loanDate: isoOf(dayNo(r.start) - r.imported.back) } }),
});
/** The loan's first event: a disbursal, or an imported opening balance. */
function open(r: Loan): Book {
  const b = new Book();
  if (r.imported === null) b.disburse(r.start, r.p);
  else b.opening(r.start, r.p, r.imported.interest);
  return b;
}

/**
 * Runs the steps as the posting services will: at every event, first recognise interest (engine due − receivable, per
 * bucket), then post the event, then the receivable is reduced by what the event settled. Returns the ledger's view.
 */
function simulate(r: Loan, onEvent?: (b: Book, date: string, recv: { i: bigint; p: bigint }, recognisedTotal: bigint) => void) {
  const s = stored(r.c);
  const o = optsOf(r);
  const b = open(r);
  let d = dayNo(r.start);
  const recv = { i: 0n, p: 0n };
  for (const st of r.steps) {
    d += st.gap;
    const date = isoOf(d);
    const before = servicingDues(b.events, s, date, o);
    // Interest is recognised when an event is posted (never on a day with no event: under ONE_MONTH_AT_MONTHLY_RATE the
    // scheme's own rule can re-price a finished month without events lower — 3a; a month-end job would see that).
    const n = b.events.length;
    const recognise = () => {
      const ri = interestToRecognise(before.interestDuePaise, recv.i);
      const rp = interestToRecognise(before.penalDuePaise, recv.p);
      recv.i += ri;
      recv.p += rp;
      return ri + rp;
    };
    let recognised = 0n;
    if (st.action === 'PAY' || st.action === 'CREDIT') {
      let amount = (before.totalPaise * BigInt(st.share)) / 1_000n + (st.action === 'PAY' ? st.extra : 0n);
      if (st.action === 'CREDIT' && amount > before.totalPaise) amount = before.totalPaise;
      if (amount > 0n) {
        const plan = paymentPlan(amount, before, r.c.allocationOrder, { excessChoice: 'CUSTOMER_CREDIT' });
        if (!plan.ok) throw new Error('a choice was given');
        recognised = recognise();
        const split = { interest: plan.split.interestPaise, penal: plan.split.penalPaise, principal: plan.split.principalPaise };
        if (st.action === 'PAY') b.pay(date, split, { excess: plan.excessPaise });
        else if (split.interest + split.penal + split.principal > 0n) b.creditIn(date, split);
        recv.i -= split.interest;
        recv.p -= split.penal;
      }
    } else if (st.action === 'TOPUP') {
      const settled = { interest: before.interestDuePaise, penal: before.penalDuePaise };
      recognised = recognise();
      b.topUp(date, settled.interest + settled.penal + 1n + st.extra, settled, st.rules as TopUpRules);
      recv.i -= settled.interest;
      recv.p -= settled.penal;
    } else if (st.action === 'RELEASE') {
      // A part release moves no money of its own (its payment, if any, is a PAYMENT): it changes no figure that day, and
      // nothing is recognised at it. (Recognising at an event that settles nothing would fix a part month's one-month
      // price that 3a's own rule re-prices by days once the month ends with nothing settled in it — a later negative, the
      // month-end case the report gives the ledger.)
      b.partRelease(date);
      const after = servicingDues(b.events, s, date, o);
      expect([after.principalPaise, after.interestDuePaise, after.penalDuePaise]).toEqual([before.principalPaise, before.interestDuePaise, before.penalDuePaise]);
      continue;
    }
    if (b.events.length > n) onEvent?.(b, date, recv, recognised);
  }
  return { b, s, d, recv, o };
}

/** The scheme with some fields changed (monthCounting kept only where the scheme still counts months). */
function withScheme(c: SchemeConfigV2, over: Partial<SchemeConfigV2>): SchemeConfigV2 {
  const next = { ...c, ...over };
  return schemeConfigV2Schema.parse({ ...next, monthCounting: monthCountingApplies(next) ? (c.monthCounting ?? 'CALENDAR_FROM_LOAN_DATE') : null });
}
const NO_PENAL = { penalRateBps: 0, penalBasis: null, penalStart: null, penalFrom: null } as const;
const NO_PART_MONTH = { partMonthAsFull: null, partMonthCharge: null, partMonthAppliesOn: null } as const;

/** An exact amount ("n" or "n/d" paise, AccrualLine.unroundedPaise / Accrual.unroundedPaise) as [n, d]. */
const exactOf = (x: string): [bigint, bigint] => {
  const [n, d] = x.split('/');
  return [BigInt(n!), BigInt(d ?? '1')];
};
/** a − b for two exact amounts, as [n, d]. */
const minus = (a: string, b: string): [bigint, bigint] => {
  const [an, ad] = exactOf(a);
  const [bn, bd] = exactOf(b);
  return [an * bd - bn * ad, ad * bd];
};
/** The principal outstanding after each event of a book, lowest first (for corrections that must not go below zero). */
function lowestPrincipal(events: readonly LoanEventLike[]): bigint {
  let p = 0n;
  let low: bigint | null = null;
  for (const e of events) {
    const pl = e.payload as { split?: { principalPaise: string }; amountPaise?: string };
    if (e.kind === 'DISBURSAL' || e.kind === 'OPENING_BALANCE') p += e.principalPaise;
    else if (e.kind === 'TOP_UP') p += e.principalPaise;
    else if ((e.kind === 'PAYMENT' || e.kind === 'ADJUSTMENT_IN') && pl.split) p -= BigInt(pl.split.principalPaise);
    low = low === null || p < low ? p : low;
  }
  return low ?? 0n;
}

describe('servicing engine properties', () => {
  for (const mode of ROUNDING_MODES) {
    for (const scope of ROUNDING_SCOPES) {
      it(`ledger receivable = engine due after every event and any sequence of payments, top-ups and credits (${mode}, ${scope}; 3a M-7)`, () => {
        const arb = arbLoan.map((r) => ({
          ...r, c: schemeConfigV2Schema.parse({ ...r.c, roundingMode: mode, roundingTieBreak: mode === 'RUPEE_UP' ? null : (r.c.roundingTieBreak ?? 'HALF_EVEN'), roundingApplies: scope }),
        }));
        fc.assert(fc.property(arb, (r) => {
          const { b, s, d, recv, o } = simulate(r, (book, date, rv, recognised) => {
            const after = servicingDues(book.events, stored(r.c), date, optsOf(r));
            checkServicingInvariants(after.accrual);
            // The event settled exactly what it said: nothing else moved on its date.
            expect([after.interestDuePaise, after.penalDuePaise]).toEqual([rv.i, rv.p]);
            // Without reversals or back-dated events, recognition (interest + penal) never goes backwards — no exception
            // (I-5: an increase inside a part month already charged has its own line; the settled line is never re-rounded).
            expect(recognised >= 0n).toBe(true);
          });
          // A later statement: recognising the difference brings the ledger to the engine again.
          const end = servicingDues(b.events, s, isoOf(d + r.endGap), o);
          const ri = interestToRecognise(end.interestDuePaise, recv.i);
          const rp = interestToRecognise(end.penalDuePaise, recv.p);
          expect(ri + rp >= 0n).toBe(true);
          expect([recv.i + ri, recv.p + rp]).toEqual([end.interestDuePaise, end.penalDuePaise]);
          checkServicingInvariants(end.accrual);
        }));
      });
    }
  }

  it('paying the closing quote (≥ the dues that day) leaves exactly zero — that day and every day after; also a renewal out (closing rules APPLY / NOT_APPLY)', () => {
    const how = fc.constantFrom('CLOSE' as const, ...CLOSING_RULES.map((x) => `RENEW_${x}` as const));
    fc.assert(fc.property(arbLoan, fc.integer({ min: 0, max: 60 }), how, (r, later, way) => {
      const { b, s, d, o } = simulate(r);
      const date = isoOf(d + r.endGap);
      const q = settlementQuote(b.events, s, date, { customerCreditPaise: 0n }, o);
      checkServicingInvariants(q.accrual);
      // The closing quote never charges less than the dues of that day (closing only adds: minimum days, closing-only part
      // months), compared exactly — per-day / per-line rounding of a part month spread over its days can move a paisa.
      const [gn] = minus(q.accrual.unroundedPaise, servicingDues(b.events, s, date, o).accrual.unroundedPaise);
      expect(gn >= 0n).toBe(true);
      if (way === 'CLOSE') {
        if (q.amountToPayPaise > 0n) {
          const plan = paymentPlan(q.amountToPayPaise, q, r.c.allocationOrder, { excessChoice: null });
          if (!plan.ok) throw new Error('the quote has no excess');
          expect(plan.split).toEqual({ interestPaise: q.interestDuePaise, penalPaise: q.penalDuePaise, principalPaise: q.principalPaise });
          b.pay(date, { interest: q.interestDuePaise, penal: q.penalDuePaise, principal: q.principalPaise });
        }
        b.close(date);
      } else {
        // A renewal (MMGC 1.5): interest and penal paid first (per the old loan's closing rules), the principal carried OUT.
        const apply = way === 'RENEW_APPLY';
        const dues = apply ? q : servicingDues(b.events, s, date, o);
        if (dues.interestDuePaise + dues.penalDuePaise > 0n) b.pay(date, { interest: dues.interestDuePaise, penal: dues.penalDuePaise, principal: 0n });
        if (dues.principalPaise > 0n) b.renewal(date, 'OUT', dues.principalPaise);
        b.close(date, 'RENEWAL', apply ? 'APPLY' : 'NOT_APPLY');
      }
      for (const asOf of [date, isoOf(d + r.endGap + later)]) {
        const z = servicingDues(b.events, s, asOf, o);
        checkServicingInvariants(z.accrual);
        expect([z.principalPaise, z.interestDuePaise, z.penalDuePaise, z.totalPaise]).toEqual([0n, 0n, 0n, 0n]);
      }
    }));
  });

  it('review C1: a scheme saved with every rule it needs (needsPartMonthAfterByDays) never makes the engine ask for one — no engine option passed', () => {
    // As production runs: the I-2 rule is set on the scheme exactly when the scheme needs it (as schemeConfigV2For
    // demands at save), and NO engine option is passed. Half the loans are forced onto a part month charged as one month
    // at the monthly rate (on any settlement or only at closing) so the case is hit often.
    const arb = fc.tuple(arbLoan, fc.boolean(), fc.integer({ min: 1, max: 28 }), fc.constantFrom('ANY_SETTLEMENT' as const, 'CLOSING_ONLY' as const))
      .map(([r, force, threshold, on]): Loan => {
        const oneMonth = force && r.c.interestBasis === 'MONTHLY_RATE' && r.c.monthlyToDaily !== 'CALENDAR_MONTH_THEN_DAILY'
          ? withScheme(r.c, { partMonthAsFull: { thresholdDays: threshold }, partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', partMonthAppliesOn: on })
          : r.c;
        const c = schemeConfigV2Schema.parse({ ...oneMonth, partMonthAfterByDays: needsPartMonthAfterByDays(oneMonth) ? r.partMonthAfterByDays : null });
        expect(missingSchemeRules(c)).toEqual([]);
        return { ...r, c, schemeRuleOnly: true };
      });
    const eligibility = { eligible: true, eligiblePaise: 10_000_000_000n, reasons: [] };
    fc.assert(fc.property(arb, fc.integer({ min: 0, max: 60 }), (r, later) => {
      const { b, s, d, o } = simulate(r);
      expect(o.partMonthAfterByDays).toBeUndefined();
      for (const asOf of [isoOf(d + r.endGap), isoOf(d + r.endGap + later)]) {
        servicingDues(b.events, s, asOf, o);
        settlementQuote(b.events, s, asOf, { customerCreditPaise: 0n }, o);
        for (const oldLoanClosingRules of CLOSING_RULES) {
          renewalRequirement(b.events, s, asOf, { oldLoanClosingRules, newEligibility: eligibility, metalValuePaise: 20_000_000_000n, ...o });
        }
      }
    }));
  });

  it('final review (CI seed 1888974599): closing never re-prices a part month already due — closing-only one month at the rate', () => {
    // Imported loan anchored 5 days back (30 Dec 2023), months from the 30th, dues at each calendar month end; ₹1.14 of penal
    // paid on 6 Apr 2024, then the closing quote the same day. Before the fix the closing counted 30 Mar – 30 Apr as one
    // month, re-priced 30 Mar – 1 Apr (already due in March's cycle), lowered March's penal by a paisa and threw.
    const c = schemeConfigV2Schema.parse({
      schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps: 1, dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthlyToDaily: 'DIV_30', annualToDaily: null,
      minimumDays: 0, graceDays: 0, penalRateBps: 84, penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE', penalFrom: 'DUE_DATE',
      partMonthAsFull: { thresholdDays: 1 }, partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', partMonthAppliesOn: 'CLOSING_ONLY', partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH',
      monthCounting: 'CALENDAR_FROM_LOAN_DATE', interestDueCycle: { kind: 'CALENDAR_MONTH_END' }, firstStubCycle: 'OWN_CYCLE', roundingMode: 'PAISA',
      roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_STATEMENT', allocationOrder: ['PENAL', 'INTEREST', 'PRINCIPAL'], loanPerGramPaise: { 916: '500000' },
      maxLtvBps: 7500, tenure: { unit: 'DAYS', count: 30 }, minAmountPaise: null, maxAmountPaise: null, emiMethod: null,
    });
    const rules = { tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'APPLY' } as const;
    const r = {
      c, start: '2024-01-04', p: 40_322_581n, endGap: 0, imported: { interest: 0n, anchor: 'ORIGINAL_LOAN_DATE', back: 5 }, partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH',
      schemeRuleOnly: true,
      steps: [{ gap: 46, action: 'PAY', share: 0, extra: 0n, rules }, { gap: 47, action: 'PAY', share: 0, extra: 114n, rules }],
    } as unknown as Loan;
    const { b, s, d, o } = simulate(r);
    const asOf = isoOf(d + r.endGap);
    const dues = servicingDues(b.events, s, asOf, o);
    const q = settlementQuote(b.events, s, asOf, { customerCreditPaise: 0n }, o);
    // Closing only adds: never less interest or penal than the dues of that day.
    expect(q.interestDuePaise >= dues.interestDuePaise).toBe(true);
    expect(q.penalDuePaise).toBe(dues.penalDuePaise);
  });

  it('a reversal restores the state without the reversed event (re-derived, never patched)', () => {
    fc.assert(fc.property(arbLoan, fc.nat(), (r, pick) => {
      const { b, s, d, o } = simulate(r);
      const reversible = b.events.filter((e) => e.kind !== 'DISBURSAL' && e.kind !== 'OPENING_BALANCE');
      fc.pre(reversible.length > 0);
      const target = reversible[pick % reversible.length]!;
      const asOf = isoOf(d + r.endGap);
      const without = b.events.filter((e) => e !== target);
      b.reverse(isoOf(d), target);
      // P-M25: a history that cannot be read without the event is skipped (fc.pre), never compared as two equal throws.
      let expected: ReturnType<typeof accrue> | null = null;
      try {
        expected = accrue(without, s, asOf, o);
      } catch {
        expected = null;
      }
      fc.pre(expected !== null);
      expect(accrue(b.events, s, asOf, o)).toEqual(expected);
    }));
  });

  it('a top-up and the repayment of the same amount on the same day leave the loan as it was (no part month counted as full on a settlement)', () => {
    const arb = arbLoan.filter((r) => r.c.partMonthAppliesOn !== 'ANY_SETTLEMENT');
    fc.assert(fc.property(arb, fc.bigInt({ min: 1n, max: 500_000_000n }), (r, x) => {
      const { b, s, d, o } = simulate({ ...r, steps: r.steps.filter((st) => st.action !== 'TOPUP') });
      const plain = new Book();
      for (const e of b.events) plain.events.push(e);
      const date = isoOf(d);
      const dues = servicingDues(b.events, s, date, o);
      b.topUp(date, dues.interestDuePaise + dues.penalDuePaise + x, { interest: dues.interestDuePaise, penal: dues.penalDuePaise }, KEEP);
      b.pay(date, { interest: 0n, penal: 0n, principal: dues.interestDuePaise + dues.penalDuePaise + x });
      // The dues the top-up settled are, without it, a payment of them.
      if (dues.interestDuePaise + dues.penalDuePaise > 0n) plain.pay(date, { interest: dues.interestDuePaise, penal: dues.penalDuePaise, principal: 0n });
      const later = isoOf(d + r.endGap);
      const fig = (a: ReturnType<typeof accrue>) => [a.principalPaise, a.interestPaise, a.penalPaise, a.totalPaise];
      expect(fig(accrue(b.events, s, later, o))).toEqual(fig(accrue(plain.events, s, later, o)));
    }));
  });

  it('every screen shows the same figures: loanBalance (360, list, loan page) = servicingDues (3a I3)', () => {
    fc.assert(fc.property(arbLoan, (r) => {
      const { b, s, d, o } = simulate(r);
      const asOf = isoOf(d + r.endGap);
      const lb = loanBalance(r.imported === null
        ? { source: 'NATIVE', loanDate: r.start, openingAnchor: null, scheme: s, events: b.events, partMonthAfterByDays: r.partMonthAfterByDays }
        : { source: 'IMPORT', loanDate: isoOf(dayNo(r.start) - r.imported.back), openingAnchor: r.imported.anchor, scheme: s, events: b.events,
          partMonthAfterByDays: r.partMonthAfterByDays }, asOf);
      const dues = servicingDues(b.events, s, asOf, o);
      expect(lb.kind).toBe('ACCRUED');
      if (lb.kind === 'ACCRUED') {
        expect([lb.balance.principalPaise, lb.balance.interestPaise, lb.balance.penalPaise, lb.balance.totalPaise])
          .toEqual([dues.principalPaise, dues.interestDuePaise, dues.penalDuePaise, dues.totalPaise]);
      }
    }));
  });

  it('final review C-1: a back-dated payment the service lets through (nothing dated after it) leaves the loan readable as of today', () => {
    // The real flow: the payment is planned on the dues as of its own date D (paymentPlan on servicingDues(D)) and recorded
    // last (seq after every event). The service refuses it when any event is dated after D (payments.ts
    // assertNothingRecordedAfter); here D is on or after the last event's date, at most `back` days before "today".
    fc.assert(fc.property(arbLoan, fc.nat({ max: 30 }), fc.integer({ min: 1, max: 1_000 }), (r, back, share) => {
      const { b, s, d, o } = simulate(r);
      const today = d + r.endGap;
      const last = Math.max(...b.events.map((e) => dayNo(e.eventDate)));
      const D = Math.max(last, today - back);
      const before = servicingDues(b.events, s, isoOf(D), o);
      const amount = (before.interestDuePaise + before.penalDuePaise) * BigInt(share) / 1_000n;
      fc.pre(amount > 0n);
      const plan = paymentPlan(amount, before, r.c.allocationOrder, { excessChoice: 'CUSTOMER_CREDIT' });
      if (!plan.ok) throw new Error('a choice was given');
      b.pay(isoOf(D), { interest: plan.split.interestPaise, penal: plan.split.penalPaise, principal: plan.split.principalPaise });
      const after = servicingDues(b.events, s, isoOf(today), o);
      expect(after.interestDuePaise >= 0n && after.penalDuePaise >= 0n && after.principalPaise >= 0n).toBe(true);
    }));
  });

  it('a principal repayment lowers later interest by exactly the repaid amount × rate × days (twin loan lent with the lower principal)', () => {
    const arb = fc.record({ r: arbLoan, at: fc.integer({ min: 0, max: 200 }), share: fc.integer({ min: 1, max: 999 }), gap: fc.integer({ min: 1, max: 400 }) });
    fc.assert(fc.property(arb, ({ r, at, share, gap }) => {
      // No penal and no part month counted as full: interest is then linear in the principal day by day.
      const c = withScheme(r.c, { ...NO_PENAL, ...NO_PART_MONTH });
      const s = stored(c);
      const x = (r.p * BigInt(share)) / 1_000n;
      fc.pre(x > 0n);
      const day = isoOf(dayNo(r.start) + at);
      const loan = (principal: bigint, repay: bigint) => {
        const b = new Book();
        b.disburse(r.start, principal);
        const due = servicingDues(b.events, s, day);
        if (due.interestDuePaise + repay > 0n) b.pay(day, { interest: due.interestDuePaise, penal: 0n, principal: repay });
        return b;
      };
      const a = loan(r.p, x);
      const twin = loan(r.p - x, 0n);
      // From the day after the repayment (it counts from the first day not yet charged), both loans run on p − x.
      const t1 = isoOf(dayNo(day) + 1);
      const t2 = isoOf(dayNo(day) + 1 + gap);
      const inc = (b: Book) => minus(accrue(b.events, s, t2).unroundedPaise, accrue(b.events, s, t1).unroundedPaise);
      const [an, ad] = inc(a);
      const [bn, bd] = inc(twin);
      expect(an * bd).toBe(bn * ad);
      expect(accrue(a.events, s, t2).principalPaise).toBe(r.p - x);
    }));
  });

  it('paying every due within its grace days: no penal, no overdue episode, a clean repayment history', () => {
    const arb = fc.record({ r: arbLoan, waits: fc.array(fc.nat(), { minLength: 1, maxLength: 8 }) });
    fc.assert(fc.property(arb, ({ r, waits }) => {
      // Penal on interest dues (not on the tenure end), a loan large enough that no due rounds to nothing.
      // Not with dues at the month end when the due date's own day is not charged on the due date — paying the whole quote
      // on the due date then leaves that day unpaid in the due (report "Money review fixes (2 Dec)", findings S-1 / S-2,
      // for MMGC): S-1 the as-of day is never charged (LOAN_DAY_CHARGED_ASOF_NOT); S-2 both days charged with a 1-day
      // part-month rule, where Q3 ends the month before an as-of day that is a monthly date (a loan of the 31st).
      const q3 = r.c.dayCount === 'BOTH_DAYS_CHARGED' && r.c.partMonthAsFull?.thresholdDays === 1 && r.c.monthCounting !== null;
      const monthEndGap = r.c.interestDueCycle.kind === 'CALENDAR_MONTH_END' && (r.c.dayCount === 'LOAN_DAY_CHARGED_ASOF_NOT' || q3);
      const c = withScheme(r.c, { ...(r.c.penalRateBps > 0 ? { penalStart: 'AFTER_INTEREST_DUE' as const } : {}), tenure: { unit: 'DAYS', count: 3_650 },
        ...(monthEndGap ? { interestDueCycle: { kind: 'DAYS' as const, days: 30 }, firstStubCycle: null } : {}) });
      const s = stored(c);
      const o = { partMonthAfterByDays: r.partMonthAfterByDays };
      const b = new Book();
      b.disburse(r.start, 100_000_000n + r.p);
      let last = dayNo(r.start) - 1; // a due may fall on the loan day itself (a month-end cycle from the 31st)
      for (const w of waits) {
        // The next due date after the last payment, paid in full within its grace days.
        const ahead = servicingDues(b.events, s, isoOf(last + 400), o);
        const next = ahead.detail.items.find((i) => i.kind === 'INTEREST' && i.dueDate !== null && dayNo(i.dueDate) > last);
        if (!next?.dueDate) break;
        const payOn = dayNo(next.dueDate) + (w % (c.graceDays + 1));
        const due = servicingDues(b.events, s, isoOf(payOn), o);
        fc.pre(due.interestDuePaise > 0n);
        b.pay(isoOf(payOn), { interest: due.interestDuePaise, penal: due.penalDuePaise, principal: 0n });
        last = payOn;
      }
      fc.pre(b.events.length > 1);
      const end = servicingDues(b.events, s, isoOf(last), o);
      expect([end.penalDuePaise, end.detail.overdue]).toEqual([0n, []]);
      expect(repaymentHistory(b.events, s, isoOf(last), 120, o).clean).toBe(true);
    }));
  });

  it('an opening-balance correction: either rule charges the same interest in all (re-derived vs catch-up), and neither shows before its date', () => {
    const arb = fc.record({ r: arbLoan, gap: fc.integer({ min: 0, max: 90 }), up: fc.boolean(), share: fc.integer({ min: 1, max: 1_000 }), interest: fc.bigInt({ min: 0n, max: 1_000_000n }) });
    fc.assert(fc.property(arb, ({ r, gap, up, share, interest }) => {
      // Exact figures (rounded once, to the paisa), no penal, no part month counted as full: the two rules differ only in
      // when the interest on the corrected amount falls due (and so in penal, which is off here).
      const c = withScheme(r.c, { ...NO_PENAL, ...NO_PART_MONTH, roundingMode: 'PAISA', roundingTieBreak: 'HALF_EVEN', roundingApplies: 'PER_STATEMENT' });
      const loan: Loan = { ...r, c, imported: r.imported ?? { interest: 0n, anchor: 'AS_OF_DATE', back: 0 } };
      const { b, s, d, o } = simulate(loan);
      const date = isoOf(d + gap);
      const low = lowestPrincipal(b.events);
      const delta = up ? (r.p * BigInt(share)) / 1_000n + 1n : (low * BigInt(share)) / 1_000n;
      fc.pre(delta > 0n);
      const run = (rule: (typeof OPENING_CORRECTION_INTEREST_RULES)[number]) => {
        const x = new Book();
        for (const e of b.events) x.events.push(e);
        if (up) x.correctOut(date, delta, interest, rule);
        else x.correctIn(date, { interest: 0n, penal: 0n, principal: delta }, rule);
        return x;
      };
      const later = isoOf(d + gap + r.endGap);
      // A correction down that credits interest already paid over-settles the loan under either rule: refused (never a
      // silent loss) — the correction service routes such an excess (see the report). Only comparable cases here.
      const tryDues = (rule: (typeof OPENING_CORRECTION_INTEREST_RULES)[number]) => {
        try {
          return servicingDues(run(rule).events, s, later, o);
        } catch (e) {
          if (!up && e instanceof LoanEventError && /more interest was settled/i.test(e.message)) return null;
          throw e;
        }
      };
      const both = OPENING_CORRECTION_INTEREST_RULES.map(tryDues);
      fc.pre(both[0] !== null && both[1] !== null);
      const [cu, rd] = both;
      checkServicingInvariants(cu!.accrual);
      checkServicingInvariants(rd!.accrual);
      expect(cu!.principalPaise).toBe(rd!.principalPaise);
      // Same exact interest in all, but for the credit of a correction down — final review m-G2: priced from the one
      // rounded total, so the exact figures differ by at most one paisa and the amounts owed are the same.
      const [n, dd] = minus(cu!.accrual.unroundedPaise, rd!.accrual.unroundedPaise);
      expect((n < 0n ? -n : n) <= dd).toBe(true);
      expect(cu!.totalPaise).toBe(rd!.totalPaise);
      // The day before the correction, both are the loan without it.
      if (gap > 0) {
        const before = isoOf(d + gap - 1);
        const fig = (x: ReturnType<typeof servicingDues>) => [x.principalPaise, x.interestDuePaise, x.penalDuePaise];
        const without = fig(servicingDues(b.events, s, before, o));
        for (const rule of OPENING_CORRECTION_INTEREST_RULES) expect(fig(servicingDues(run(rule).events, s, before, o))).toEqual(without);
      }
    }));
  });

  it('payments never create negative buckets; the parts and the excess add up to the payment', () => {
    const due = fc.bigInt({ min: 0n, max: 10_000_000_000n });
    fc.assert(fc.property(fc.bigInt({ min: 1n, max: 30_000_000_000n }), due, due, due, fc.shuffledSubarray([...ALLOCATION_BUCKETS], { minLength: 3, maxLength: 3 }),
      (amount, i, pe, pr, order) => {
        const p = paymentPlan(amount, { interestDuePaise: i, penalDuePaise: pe, principalPaise: pr }, order, { excessChoice: 'REFUND' });
        if (!p.ok) throw new Error('a choice was given');
        expect(p.split.interestPaise + p.split.penalPaise + p.split.principalPaise + p.excessPaise).toBe(amount);
        expect(p.split.interestPaise <= i && p.split.penalPaise <= pe && p.split.principalPaise <= pr).toBe(true);
        for (const l of p.lines) expect(l.leftPaise >= 0n && l.paidPaise >= 0n).toBe(true);
        expect(p.excessPaise > 0n).toBe(amount > i + pe + pr);
      }));
  });
});

describe('regression: a re-priced history rounds one unit lower than when it was settled (CI seed 1747153692)', () => {
  it('a 1-paisa rounding over-settlement is folded, never refused', () => {
    // ₹1 at 0.01 % a month, penal 0.5 % after a 30-day tenure, PER_STATEMENT paisa rounding (half up), a part month
    // charged as a full month. On 2 Mar the exact interest + penal is 41/75 paise → rounded once: 1 paisa, paid with the
    // principal. On 31 Mar the same history prices March by days: exactly less than 1 paisa was charged, so 1 settled
    // − exact < 1 unit — a rounding difference only: nothing is due, and no error.
    const c = schemeConfigV2Schema.parse({
      schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps: 1, dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthlyToDaily: 'DIV_30', annualToDaily: null,
      minimumDays: 0, graceDays: 0, penalRateBps: 50, penalBasis: 'PRINCIPAL', penalStart: 'AFTER_TENURE_END', penalFrom: 'DUE_DATE',
      partMonthAsFull: { thresholdDays: 1 }, partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', partMonthAppliesOn: 'ANY_SETTLEMENT', partMonthAfterByDays: null,
      monthCounting: 'CALENDAR_FROM_LOAN_DATE', interestDueCycle: { kind: 'DAYS', days: 1 }, firstStubCycle: null, roundingMode: 'PAISA',
      roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_STATEMENT', allocationOrder: ['PENAL', 'PRINCIPAL', 'INTEREST'], loanPerGramPaise: { 916: '500000' },
      maxLtvBps: 7500, tenure: { unit: 'DAYS', count: 30 }, minAmountPaise: null, maxAmountPaise: null, emiMethod: null,
    });
    const s = stored(c);
    const o: ServicingOptions = { partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' };
    const b = new Book();
    b.disburse('2024-01-01', 100n);
    const due = servicingDues(b.events, s, '2024-03-02', o);
    expect([due.principalPaise, due.interestDuePaise, due.penalDuePaise]).toEqual([100n, 1n, 0n]);
    b.pay('2024-03-02', { interest: 1n, penal: 0n, principal: 100n }, { excess: 0n });
    const later = servicingDues(b.events, s, '2024-03-31', o);
    expect([later.principalPaise, later.interestDuePaise, later.penalDuePaise, later.totalPaise]).toEqual([0n, 0n, 0n, 0n]);
  });
});
