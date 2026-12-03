import { describe, expect, it } from 'vitest';
import { isBalanced } from '@mmgc/domain';
import { postFeeRecognition } from './posting-rules-emi';

const ctx = { loanId: 'l', subHead: 'PL-001', concernId: 'c', concernCode: 'GRC', loanType: 'UNSECURED' as const, branchId: 'b', businessDate: '2026-12-03' };

describe('postFeeRecognition (H: EMI late charges booked as the difference)', () => {
  it('₹500 → DR fee receivable / CR fee income, FEE_CHARGE keyed by its source; balanced', () => {
    const [d] = postFeeRecognition({ ...ctx, feesPaise: 50_000n, source: { type: 'payment', id: 'p' } });
    expect(d).toMatchObject({ kind: 'FEE_CHARGE', source: { type: 'payment', id: 'p' } });
    expect(d!.entries.map((e) => [e.side, e.amountPaise])).toEqual([['DR', 50_000n], ['CR', 50_000n]]);
    expect(d!.entries[0]!.accountCode).toMatch(/FEE/i);
    expect(isBalanced(d!.entries)).toBe(true);
  });
  it('negative → the reverse; zero → nothing; a gold loan is refused', () => {
    const [d] = postFeeRecognition({ ...ctx, feesPaise: -100n, source: { type: 'payment', id: 'p' } });
    expect(d!.entries.map((e) => e.side)).toEqual(['DR', 'CR']);
    expect(d!.entries[1]!.accountCode).toBe(postFeeRecognition({ ...ctx, feesPaise: 100n, source: { type: 'x', id: 'y' } })[0]!.entries[0]!.accountCode);
    expect(postFeeRecognition({ ...ctx, feesPaise: 0n, source: { type: 'payment', id: 'p' } })).toEqual([]);
    expect(() => postFeeRecognition({ ...ctx, loanType: 'GOLD', feesPaise: 1n, source: { type: 'payment', id: 'p' } })).toThrow();
  });
});
