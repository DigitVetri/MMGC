// Track C worked examples (hand-computed; the engine is the one derivation — these pin what part release and closing
// show for the provisional standard scheme). Scheme: TEST_SCHEME_CONFIG_V2_MMGC — 3% a month, daily = monthly ÷ 30
// (DIV_30), the loan day charged and the as-of day not, minimum 15 days, grace 7 days, penal 2% on overdue interest from
// the grace end, calendar months from the loan date, interest due monthly on the loan day, rounding once per statement
// (paisa, half to even), interest → penal → principal; ₹5,000 a gram of 916 and 75% LTV at most.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { TEST_SCHEME_CONFIG_V2_MMGC } from '@mmgc/db/testing';
import {
  allocatePayment, parseStoredSchemeConfig, partReleaseRequirement, paymentPlan, servicingDues, settlementQuote, valueGold, eligibilityForSchemes,
  type LoanEventLike, type StoredSchemeConfig,
} from '@mmgc/domain';

const scheme: StoredSchemeConfig = parseStoredSchemeConfig(TEST_SCHEME_CONFIG_V2_MMGC);
const disbursal = (date: string, principal: bigint): LoanEventLike => ({
  id: '00000000-0000-4000-8000-000000000001', seq: 1, kind: 'DISBURSAL', eventDate: date, principalPaise: principal, interestPaise: 0n,
  payload: { requestId: '00000000-0000-4000-8000-0000000000a1', payoutId: '00000000-0000-4000-8000-0000000000b1', mode: 'CASH', ledgerTransactionId: '00000000-0000-4000-8000-0000000000c1' },
});
const RATE = [{ id: '00000000-0000-4000-8000-0000000000d1', purity: 916, rateDate: '2026-11-06', ratePaisePerGram: 720_000n }];
const candidate = {
  schemeId: '00000000-0000-4000-8000-0000000000e1', schemeVersion: 1, code: 'STD', name: 'Standard', active: true, bookable: true, config: scheme.config,
};
const payment = (seq: number, date: string, split: { interest: bigint; penal: bigint; principal: bigint }): LoanEventLike => {
  const amount = split.interest + split.penal + split.principal;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`, seq, kind: 'PAYMENT', eventDate: date, principalPaise: split.principal, interestPaise: split.interest,
    payload: {
      paymentId: `00000000-0000-4000-9000-${String(seq).padStart(12, '0')}`, mode: 'CASH', amountPaise: amount.toString(),
      split: { interestPaise: split.interest.toString(), penalPaise: split.penal.toString(), principalPaise: split.principal.toString() },
      excessPaise: '0', excessHandling: 'NONE',
    },
  };
};
const closure = (seq: number, date: string): LoanEventLike => ({
  seq, kind: 'CLOSURE', eventDate: date, principalPaise: 0n, interestPaise: 0n, payload: { reason: 'CLOSURE', closingRules: 'APPLY' },
});

describe('closing — worked examples', () => {
  it('minimum days: closed 5 days after booking pays 15 days of interest', () => {
    // ₹90,000 at 3% a month = ₹2,700 a month; ÷ 30 = ₹90 a day. 1 Nov → 6 Nov: 5 days (1st–5th charged, the 6th not)
    // = ₹450. The scheme charges at least 15 days on closing: 15 × ₹90 = ₹1,350, so ₹1,350 − ₹450 = ₹900 is added.
    // Total to close: ₹90,000 + ₹1,350 = ₹91,350.00.
    const events = [disbursal('2026-11-01', 9_000_000n)];
    const q = settlementQuote(events, scheme, '2026-11-06', { customerCreditPaise: 0n });
    expect(q.principalPaise).toBe(9_000_000n);
    expect(q.interestDuePaise).toBe(135_000n);
    expect(q.minimumDaysPaise).toBe(90_000n);
    expect(q.penalDuePaise).toBe(0n);
    expect(q.amountToPayPaise).toBe(9_135_000n);
    // Paying exactly that split and recording the CLOSURE leaves nothing owed (closeLoanInTx's check).
    const paid = [...events, payment(2, '2026-11-06', { interest: 135_000n, penal: 0n, principal: 9_000_000n }), closure(3, '2026-11-06')];
    expect(servicingDues(paid, scheme, '2026-11-06').totalPaise).toBe(0n);
  });

  it('closing on the interest due date: one full month, no minimum-days top-up, no penal', () => {
    // 1 Nov → 1 Dec is one calendar month: ₹2,700 (3% of ₹90,000). 30 days > 15 minimum days: nothing added. The month's
    // interest falls due on 1 Dec itself; penal starts only after the 7 grace days. Total ₹92,700.00.
    const events = [disbursal('2026-11-01', 9_000_000n)];
    const q = settlementQuote(events, scheme, '2026-12-01', { customerCreditPaise: 0n });
    expect(q.interestDuePaise).toBe(270_000n);
    expect(q.minimumDaysPaise).toBe(0n);
    expect(q.penalDuePaise).toBe(0n);
    expect(q.amountToPayPaise).toBe(9_270_000n);
    const paid = [...events, payment(2, '2026-12-01', { interest: 270_000n, penal: 0n, principal: 9_000_000n }), closure(3, '2026-12-01')];
    expect(servicingDues(paid, scheme, '2026-12-01').totalPaise).toBe(0n);
  });

  it('credit is shown, never taken off the amount to close (plan §5.6)', () => {
    const q = settlementQuote([disbursal('2026-11-01', 9_000_000n)], scheme, '2026-11-06', { customerCreditPaise: 50_000n });
    expect(q.amountToPayPaise).toBe(9_135_000n);
    expect(q.customerCreditPaise).toBe(50_000n);
    expect(q.creditCouldCoverPaise).toBe(50_000n);
  });

  it('a closing short of the quote leaves the loan owing — closeLoanInTx refuses it', () => {
    const events = [disbursal('2026-11-01', 9_000_000n), payment(2, '2026-11-06', { interest: 135_000n, penal: 0n, principal: 8_999_900n }), closure(3, '2026-11-06')];
    expect(servicingDues(events, scheme, '2026-11-06').totalPaise).toBe(100n);
  });
});

describe('part release — worked example (provisional answer 1.4)', () => {
  // Lot: chain 12 g net and ring 8 g net, both 916; ₹90,000 lent on 1 Nov; release the chain on 6 Nov at ₹7,200 a gram.
  // Ring kept: 8 g × ₹7,200 = ₹57,600 worth; the scheme allows the smallest of 75% × ₹57,600 = ₹43,200 and
  // 8 g × ₹5,000 = ₹40,000 → ₹40,000. Principal ₹90,000 − ₹40,000 = ₹50,000 to repay. A payment goes interest first
  // (1.1): 5 days' interest ₹450 is cleared ahead of the principal, so the payment needed is ₹450 + ₹50,000 = ₹50,450.
  // Principal after: ₹40,000; LTV after ₹40,000 / ₹57,600 = 69.44%.
  const events = [disbursal('2026-11-01', 9_000_000n)];
  const dues = servicingDues(events, scheme, '2026-11-06');

  it('the required payment and what is left', () => {
    expect(dues.interestDuePaise).toBe(45_000n);
    const r = partReleaseRequirement({ kept: [{ netMg: 8_000, purityPpt: 916 }], rates: RATE, scheme: candidate, dues, order: scheme.config.allocationOrder });
    if (!r.ok) throw new Error('expected ok');
    expect(r.keptValuation.metalValuePaise).toBe(5_760_000n);
    expect(r.keptEligiblePaise).toBe(4_000_000n);
    expect(r.principalReductionPaise).toBe(5_000_000n);
    expect(r.requiredPaymentPaise).toBe(5_045_000n);
    expect(r.split).toEqual({ interestPaise: 45_000n, penalPaise: 0n, principalPaise: 5_000_000n });
    expect(r.principalAfterPaise).toBe(4_000_000n);
    expect(r.ltvAfterBps).toBe(6944);
  });

  it('keeping the chain instead: 12 g allows ₹60,000, so ₹30,450 is needed', () => {
    // Chain kept: 12 g × ₹7,200 = ₹86,400; 75% = ₹64,800; 12 g × ₹5,000 = ₹60,000 → ₹60,000. ₹90,000 − ₹60,000 = ₹30,000
    // + ₹450 interest first = ₹30,450.
    const r = partReleaseRequirement({ kept: [{ netMg: 12_000, purityPpt: 916 }], rates: RATE, scheme: candidate, dues, order: scheme.config.allocationOrder });
    if (!r.ok) throw new Error('expected ok');
    expect(r.requiredPaymentPaise).toBe(3_045_000n);
  });

  it('releasing every jewel is a closing (NOTHING_KEPT)', () => {
    const r = partReleaseRequirement({ kept: [], rates: RATE, scheme: candidate, dues, order: scheme.config.allocationOrder });
    expect(r).toMatchObject({ ok: false, reason: 'NOTHING_KEPT' });
  });

  it('property: after paying exactly the required amount, the principal left is within the kept gold’s eligibility', () => {
    fc.assert(fc.property(
      fc.array(fc.record({ netMg: fc.integer({ min: 100, max: 60_000 }), purityPpt: fc.constant(916) }), { minLength: 1, maxLength: 6 }),
      fc.bigInt({ min: 100_000n, max: 50_000_000n }),
      fc.integer({ min: 0, max: 200 }),
      fc.integer({ min: 400_000, max: 900_000 }),
      (kept, principal, days, rate) => {
        const start = '2026-01-01';
        const asOf = new Date(Date.UTC(2026, 0, 1 + days)).toISOString().slice(0, 10);
        const ev = [disbursal(start, principal)];
        const d = servicingDues(ev, scheme, asOf);
        const rates = [{ ...RATE[0]!, rateDate: asOf, ratePaisePerGram: BigInt(rate) }];
        const r = partReleaseRequirement({ kept, rates, scheme: candidate, dues: d, order: scheme.config.allocationOrder });
        if (!r.ok) return true;
        const [el] = eligibilityForSchemes(valueGold(kept, rates), kept, [candidate]);
        // The payment, split by the allocation order, takes the principal down to (at most) the eligible amount.
        const a = allocatePayment(r.requiredPaymentPaise, { INTEREST: d.interestDuePaise, PENAL: d.penalDuePaise, PRINCIPAL: d.principalPaise }, scheme.config.allocationOrder);
        const left = d.principalPaise - a.PRINCIPAL;
        expect(left).toBe(r.principalAfterPaise);
        expect(left <= el!.eligiblePaise).toBe(true);
        // …and the same payment, planned as A's counter plans it, is the requirement's split with no excess.
        if (r.requiredPaymentPaise > 0n) {
          const plan = paymentPlan(r.requiredPaymentPaise, d, scheme.config.allocationOrder, { excessChoice: null });
          expect(plan.ok && plan.split).toEqual(r.split);
        }
        return true;
      },
    ), { numRuns: 300 });
  });
});
