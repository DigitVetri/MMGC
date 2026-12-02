// Track B: hand-computed worked examples for each option of the TBC setting servicing.topUp (copied into the TOP_UP
// event, so the engine re-derives the same figures later), and properties of the top-up eligibility the service
// composes (valueGold → 3a eligibilityForSchemes under the pinned scheme → the engine's topUpEligibility).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  eligibilityForSchemes, parseStoredSchemeConfig, servicingDues, settlementQuote, topUpEligibility, valueGold, type LoanEventLike, type TopUpRules,
} from '@mmgc/domain';
import { TOPUP_SCHEME_CONFIG } from './test-support/topup-world';

const stored = parseStoredSchemeConfig(TOPUP_SCHEME_CONFIG);
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/**
 * ₹60,000 lent on 10 Jan 2026 (3 % a month ÷ 30 = ₹60 a day); ₹10,000 topped up on 10 Mar 2026, taking from it the
 * interest of 59 days × ₹60 = ₹3,540 and the penal on the 10 Feb due (31 days × ₹60 = ₹1,860, unpaid after the 7 grace
 * days): ₹1,860 × 2 % ÷ 30 × 21 days (17 Feb – 10 Mar) = ₹26.04. Payout ₹10,000 − ₹3,540 − ₹26.04 = ₹6,433.96.
 */
const events = (rules: TopUpRules): LoanEventLike[] => [
  { id: U(1), seq: 1, kind: 'DISBURSAL', eventDate: '2026-01-10', principalPaise: 6_000_000n, interestPaise: 0n, payload: { requestId: U(2), payoutId: U(3), mode: 'CASH', ledgerTransactionId: U(4) } },
  {
    id: U(5), seq: 2, kind: 'TOP_UP', eventDate: '2026-03-10', principalPaise: 1_000_000n, interestPaise: 354_000n,
    payload: { requestId: U(6), amountPaise: '1000000', settled: { interestPaise: '354000', penalPaise: '2604' }, netPayoutPaise: '643396', goldRateIds: [U(7)], rules },
  },
];

describe('servicing.topUp — tenure (worked examples)', () => {
  it('KEEP_MATURITY: the loan still matures 12 months after 10 Jan 2026 → 10 Jan 2027', () => {
    const d = servicingDues(events({ tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'NOT_APPLY' }), stored, '2026-03-15');
    expect(d.detail.maturity).toBe('2027-01-10');
  });
  it('RESTART_FROM_TOPUP: the tenure counts again from the top-up → 10 Mar 2027', () => {
    const d = servicingDues(events({ tenure: 'RESTART_FROM_TOPUP', minimumDaysOnTopUp: 'NOT_APPLY' }), stored, '2026-03-15');
    expect(d.detail.maturity).toBe('2027-03-10');
  });
});

describe('servicing.topUp — minimum days on the top-up (worked examples, closing 5 days after the top-up)', () => {
  it('NOT_APPLY: 5 days × ₹70 (₹70,000 × 3 % ÷ 30) = ₹350', () => {
    const q = settlementQuote(events({ tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'NOT_APPLY' }), stored, '2026-03-15', { customerCreditPaise: 0n });
    expect([q.interestDuePaise, q.penalDuePaise]).toEqual([35_000n, 0n]);
    expect(q.amountToPayPaise).toBe(7_000_000n + 35_000n);
  });
  it('APPLY: the ₹10,000 top-up is charged its 15 minimum days — ₹350 + 10 more days × ₹10 = ₹450', () => {
    const q = settlementQuote(events({ tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'APPLY' }), stored, '2026-03-15', { customerCreditPaise: 0n });
    expect(q.interestDuePaise).toBe(45_000n);
    expect(q.minimumDaysPaise).toBe(10_000n);
  });
});

describe('top-up eligibility properties (the service’s composition)', () => {
  const jewel = fc.record({ netMg: fc.integer({ min: 100, max: 200_000 }), purityPpt: fc.constant(916) });
  const quote = (jewels: { netMg: number; purityPpt: number }[], rate: bigint, principal: bigint, interest: bigint) => {
    const v = valueGold(jewels, [{ id: U(9), purity: 916, rateDate: '2026-12-01', ratePaisePerGram: rate }]);
    const [el] = eligibilityForSchemes(v, jewels, [{ schemeId: U(10), schemeVersion: 1, code: 'T', name: 'T', active: true, bookable: true, config: stored.config }]);
    return topUpEligibility({
      eligibility: el!, metalValuePaise: v.metalValuePaise, requestedPaise: null,
      dues: { principalPaise: principal, interestDuePaise: interest, penalDuePaise: 0n, closed: false },
    });
  };
  it('the largest top-up is never negative and never falls when the approved rate rises', () => {
    fc.assert(fc.property(
      fc.array(jewel, { minLength: 1, maxLength: 6 }), fc.bigInt({ min: 100_000n, max: 2_000_000n }), fc.bigInt({ min: 0n, max: 1_000_000n }),
      fc.bigInt({ min: 0n, max: 50_000_000n }), fc.bigInt({ min: 0n, max: 500_000n }),
      (jewels, rate, rise, principal, interest) => {
        const low = quote(jewels, rate, principal, interest);
        const high = quote(jewels, rate + rise, principal, interest);
        expect(low.maxTopUpPaise >= 0n).toBe(true);
        expect(high.maxTopUpPaise >= low.maxTopUpPaise).toBe(true);
        expect(high.eligibleTotalPaise >= low.eligibleTotalPaise).toBe(true);
        // The payout is the top-up less the dues taken from it (provisional answer 1.3).
        expect(low.netPayoutPaise).toBe(low.topUpPaise - low.settleInterestPaise - low.settlePenalPaise);
      },
    ), { numRuns: 300 });
  });
});
