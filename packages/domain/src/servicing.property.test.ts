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
import { ALLOCATION_BUCKETS, ROUNDING_SCOPES, schemeConfigV2Schema, type SchemeConfigV2 } from './scheme-v2';
import { interestToRecognise, paymentPlan, servicingDues, settlementQuote, type ServicingOptions } from './servicing';
import { TOP_UP_MINIMUM_DAYS_RULES, TOP_UP_TENURE_RULES, type TopUpRules } from './servicing-events';

fc.configureGlobal({ numRuns: Number(process.env.FC_RUNS ?? 100) });

const ACTIONS = ['PAY', 'PAY', 'PAY', 'CREDIT', 'TOPUP', 'NOTHING'] as const;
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
});
type Step = typeof arbStep extends fc.Arbitrary<infer S> ? S : never;
type Imported = NonNullable<typeof arbImported extends fc.Arbitrary<infer I> ? I : never>;
type Loan = { c: SchemeConfigV2; start: string; p: bigint; steps: Step[]; endGap: number; imported: Imported | null };

/** The engine options of the loan (an imported loan's opening anchor). */
const optsOf = (r: Loan): ServicingOptions => (r.imported === null ? {}
  : { openingAnchor: r.imported.anchor === 'AS_OF_DATE' ? { kind: 'AS_OF_DATE' } : { kind: 'ORIGINAL_LOAN_DATE', loanDate: isoOf(dayNo(r.start) - r.imported.back) } });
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
    }
    if (b.events.length > n) onEvent?.(b, date, recv, recognised);
  }
  return { b, s, d, recv, o };
}

/** One rounding unit of the scheme (PAISA: 1 paisa; RUPEE / RUPEE_UP: ₹1). */
const unitOf = (c: SchemeConfigV2) => (c.roundingMode === 'PAISA' ? 1n : 100n);
/**
 * The one case the total recognised may fall: per-line rounding, a part month counted as full on any settlement, and a
 * top-up inside it — the settled extension line is split where the top-up starts, and two rounded lines can come to
 * one unit less than the one line. (Reported; every other case never falls.)
 */
const mayDipBy = (c: SchemeConfigV2, b: Book) =>
  (c.roundingApplies === 'PER_BREAKDOWN_LINE' && c.partMonthAppliesOn === 'ANY_SETTLEMENT' && b.events.some((e) => e.kind === 'TOP_UP') ? unitOf(c) : 0n);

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
            // Without reversals, recognition (interest + penal) never goes backwards.
            expect(recognised >= -mayDipBy(r.c, book)).toBe(true);
          });
          // A later statement: recognising the difference brings the ledger to the engine again.
          const end = servicingDues(b.events, s, isoOf(d + r.endGap), o);
          const ri = interestToRecognise(end.interestDuePaise, recv.i);
          const rp = interestToRecognise(end.penalDuePaise, recv.p);
          expect(ri + rp >= -mayDipBy(r.c, b)).toBe(true);
          expect([recv.i + ri, recv.p + rp]).toEqual([end.interestDuePaise, end.penalDuePaise]);
          checkServicingInvariants(end.accrual);
        }));
      });
    }
  }

  it('paying the closing quote on its date leaves exactly zero — that day and every day after', () => {
    fc.assert(fc.property(arbLoan, fc.integer({ min: 0, max: 60 }), (r, later) => {
      const { b, s, d, o } = simulate(r);
      const date = isoOf(d + r.endGap);
      const q = settlementQuote(b.events, s, date, { customerCreditPaise: 0n }, o);
      checkServicingInvariants(q.accrual);
      if (q.amountToPayPaise > 0n) {
        const plan = paymentPlan(q.amountToPayPaise, q, r.c.allocationOrder, { excessChoice: null });
        if (!plan.ok) throw new Error('the quote has no excess');
        expect(plan.split).toEqual({ interestPaise: q.interestDuePaise, penalPaise: q.penalDuePaise, principalPaise: q.principalPaise });
        b.pay(date, { interest: q.interestDuePaise, penal: q.penalDuePaise, principal: q.principalPaise });
      }
      b.close(date);
      for (const asOf of [date, isoOf(d + r.endGap + later)]) {
        const z = servicingDues(b.events, s, asOf, o);
        checkServicingInvariants(z.accrual);
        expect([z.principalPaise, z.interestDuePaise, z.penalDuePaise, z.totalPaise]).toEqual([0n, 0n, 0n, 0n]);
      }
    }));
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
      const run = (events: typeof without) => {
        try {
          return accrue(events, s, asOf, o);
        } catch (e) {
          return (e as Error).message;
        }
      };
      expect(run(b.events)).toEqual(run(without));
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
        ? { source: 'NATIVE', loanDate: r.start, openingAnchor: null, scheme: s, events: b.events }
        : { source: 'IMPORT', loanDate: isoOf(dayNo(r.start) - r.imported.back), openingAnchor: r.imported.anchor, scheme: s, events: b.events }, asOf);
      const dues = servicingDues(b.events, s, asOf, o);
      expect(lb.kind).toBe('ACCRUED');
      if (lb.kind === 'ACCRUED') {
        expect([lb.balance.principalPaise, lb.balance.interestPaise, lb.balance.penalPaise, lb.balance.totalPaise])
          .toEqual([dues.principalPaise, dues.interestDuePaise, dues.penalDuePaise, dues.totalPaise]);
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
