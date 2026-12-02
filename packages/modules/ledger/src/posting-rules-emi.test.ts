// Track E posting rules: balanced, the right accounts, worked examples (sample figures, not MMGC's rules).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { accountCode, isBalanced } from '@mmgc/domain';
import { postEmiDisbursal, postFeeCharge } from './posting-rules-emi';

const ctx = {
  loanId: '00000000-0000-4000-8000-000000000001', subHead: 'BIKE-1', concernId: '00000000-0000-4000-8000-000000000002', concernCode: 'GRC',
  loanType: 'BIKE' as const, branchId: '00000000-0000-4000-8000-000000000003', businessDate: '2026-01-15',
};

describe('postEmiDisbursal', () => {
  it('no deduction: DR principal ₹1,00,000 / CR source ₹1,00,000', () => {
    const d = postEmiDisbursal({ ...ctx, payoutId: ctx.loanId, principalPaise: 10_000_000n, deductedInterestPaise: 0n, sourceAccountCode: 'CASH:B1' });
    expect(d.entries.map((e) => [e.accountCode, e.side, e.amountPaise])).toEqual([
      [accountCode.loanPrincipal('GRC', 'BIKE'), 'DR', 10_000_000n], ['CASH:B1', 'CR', 10_000_000n],
    ]);
    expect([d.kind, d.source, isBalanced(d.entries)]).toEqual(['DISBURSAL', { type: 'payout', id: ctx.loanId }, true]);
  });

  it('₹690.41 broken-period interest deducted: CR source ₹99,309.59 + CR interest income ₹690.41', () => {
    // 1,00,000 − 690.41 = 99,309.59.
    const d = postEmiDisbursal({ ...ctx, payoutId: ctx.loanId, principalPaise: 10_000_000n, deductedInterestPaise: 69_041n, sourceAccountCode: 'BANK:x' });
    expect(d.entries.map((e) => [e.accountCode, e.side, e.amountPaise])).toEqual([
      [accountCode.loanPrincipal('GRC', 'BIKE'), 'DR', 10_000_000n], ['BANK:x', 'CR', 9_930_959n], [accountCode.interestIncome('GRC', 'BIKE'), 'CR', 69_041n],
    ]);
    expect(isBalanced(d.entries)).toBe(true);
  });

  it('balanced for any amounts; refuses zero and a deduction of the whole loan', () => {
    fc.assert(fc.property(fc.bigInt({ min: 2n, max: 10n ** 14n }), fc.bigInt({ min: 0n, max: 10n ** 14n }), (p, x) => {
      const deducted = x % p;
      return isBalanced(postEmiDisbursal({ ...ctx, payoutId: ctx.loanId, principalPaise: p, deductedInterestPaise: deducted, sourceAccountCode: 'CASH:B1' }).entries);
    }));
    expect(() => postEmiDisbursal({ ...ctx, payoutId: ctx.loanId, principalPaise: 0n, deductedInterestPaise: 0n, sourceAccountCode: 'CASH:B1' })).toThrow();
    expect(() => postEmiDisbursal({ ...ctx, payoutId: ctx.loanId, principalPaise: 5n, deductedInterestPaise: 5n, sourceAccountCode: 'CASH:B1' })).toThrow();
  });
});

describe('postFeeCharge', () => {
  it('a ₹500 bounce charge: DR fee receivable / CR fee income, source the loan event', () => {
    const d = postFeeCharge({ ...ctx, loanEventId: ctx.concernId, fee: 'BOUNCE', amountPaise: 50_000n });
    expect(d.entries.map((e) => [e.accountCode, e.side, e.amountPaise])).toEqual([
      [accountCode.feeReceivable('GRC', 'BIKE'), 'DR', 50_000n], [accountCode.feeIncome('GRC', 'BIKE'), 'CR', 50_000n],
    ]);
    expect([d.kind, d.source, d.narration]).toEqual(['FEE_CHARGE', { type: 'loan_event', id: ctx.concernId }, 'Bounce charge on loan BIKE-1']);
  });

  it('refuses zero and a gold loan', () => {
    expect(() => postFeeCharge({ ...ctx, loanEventId: ctx.concernId, fee: 'FORECLOSURE', amountPaise: 0n })).toThrow();
    expect(() => postFeeCharge({ ...ctx, loanType: 'GOLD', loanEventId: ctx.concernId, fee: 'FORECLOSURE', amountPaise: 1n })).toThrow();
  });
});
