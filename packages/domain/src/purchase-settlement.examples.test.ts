// Review C1 (contracts part 1): a gold purchase nets the customer's loan (PDF §7.5 "any outstanding loan netted off").
// No counter money moves, so the settlement is an ADJUSTMENT_IN with reason PURCHASE_SETTLEMENT (naming the purchase),
// written with the CLOSURE (reason PURCHASE) in the same transaction — and the loan then owes exactly zero.
import { describe, expect, it } from 'vitest';
import { LAKH, cfg, stored } from '../test/interest-helpers';
import { Book, checkServicingInvariants, uid } from '../test/servicing-helpers';
import type { SchemeConfigV2Input } from './scheme-v2';
import { servicingDues, settlementQuote } from './servicing';
import { adjustmentInPayloadSchema, eventColumnsFor } from './servicing-events';

const S = (over: Partial<SchemeConfigV2Input> = {}) => stored(cfg(over));

const settle = (b: Book, date: string, purchaseId: string, s: { interest: bigint; penal: bigint; principal: bigint }) =>
  b.raw('ADJUSTMENT_IN', date, {
    reason: 'PURCHASE_SETTLEMENT', requestId: uid(6100), creditEntryId: null, purchaseId, correctionInterest: null,
    split: { interestPaise: String(s.interest), penalPaise: String(s.penal), principalPaise: String(s.principal) },
  }, { principalPaise: s.principal, interestPaise: s.interest });

describe('gold purchase netting a loan (review C1)', () => {
  it('loan ₹1,00,000 from 1 Jan, bought on 10 Jan with 15 minimum days: the quote ₹1,01,500 is settled by the purchase → nothing owed', () => {
    // Interest 3 % a month, both days charged per the test scheme: 9 days ₹900 + 6 more minimum days ₹600 = ₹1,500.
    const b = new Book();
    b.disburse('2026-01-01', LAKH);
    const s = S({ minimumDays: 15 });
    const q = settlementQuote(b.events, s, '2026-01-10', { customerCreditPaise: 0n });
    expect([q.principalPaise, q.interestDuePaise, q.penalDuePaise, q.amountToPayPaise]).toEqual([LAKH, 150_000n, 0n, 10_150_000n]);
    const adj = settle(b, '2026-01-10', uid(9100), { interest: q.interestDuePaise, penal: q.penalDuePaise, principal: q.principalPaise });
    expect(eventColumnsFor('ADJUSTMENT_IN', adj.payload)).toEqual({ principalPaise: LAKH, interestPaise: 150_000n });
    b.close('2026-01-10', 'PURCHASE', 'APPLY');
    for (const asOf of ['2026-01-10', '2026-03-31']) {
      const d = servicingDues(b.events, s, asOf);
      checkServicingInvariants(d.accrual);
      expect([d.totalPaise, d.detail.closedOn]).toEqual([0n, '2026-01-10']);
    }
    expect(servicingDues(b.events, s, '2026-01-10').accrual.breakdown.at(-1)!.formula)
      .toBe('Gold purchase settled the loan on 10 Jan 2026: interest ₹1,500, penal ₹0, principal ₹1,00,000');
  });

  it('a purchase settlement names its purchase and no credit entry; a credit adjustment names no purchase', () => {
    const base = { requestId: uid(1), split: { interestPaise: '100', penalPaise: '0', principalPaise: '900' }, correctionInterest: null };
    expect(adjustmentInPayloadSchema.safeParse({ ...base, reason: 'PURCHASE_SETTLEMENT', creditEntryId: null, purchaseId: uid(2) }).success).toBe(true);
    expect(adjustmentInPayloadSchema.safeParse({ ...base, reason: 'PURCHASE_SETTLEMENT', creditEntryId: null }).success).toBe(false);
    expect(adjustmentInPayloadSchema.safeParse({ ...base, reason: 'PURCHASE_SETTLEMENT', creditEntryId: uid(3), purchaseId: uid(2) }).success).toBe(false);
    expect(adjustmentInPayloadSchema.safeParse({ ...base, reason: 'CUSTOMER_CREDIT', creditEntryId: uid(3), purchaseId: uid(2) }).success).toBe(false);
    expect(adjustmentInPayloadSchema.safeParse({ ...base, reason: 'CUSTOMER_CREDIT', creditEntryId: uid(3) }).success).toBe(true);
    // Money review I-3: only an opening correction names how its interest is charged (servicing.openingCorrection).
    expect(adjustmentInPayloadSchema.safeParse({ ...base, reason: 'PURCHASE_SETTLEMENT', creditEntryId: null, purchaseId: uid(2), correctionInterest: 'REDERIVED_FROM_IMPORT' }).success).toBe(false);
  });
});
