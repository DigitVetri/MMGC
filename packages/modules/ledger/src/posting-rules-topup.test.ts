// Track B: the top-up and renewal postings — pure, balanced, worked by hand.
import { describe, expect, it } from 'vitest';
import { isBalanced } from '@mmgc/domain';
import { postRenewal, postTopUp } from './posting-rules-topup';

const ctx = {
  loanId: '00000000-0000-4000-8000-000000000001', subHead: 'GRC0001', concernId: '00000000-0000-4000-8000-0000000000c1', concernCode: 'GRC',
  loanType: 'GOLD' as const, branchId: '00000000-0000-4000-8000-0000000000b1', businessDate: '2026-12-02',
};

describe('postTopUp', () => {
  it('₹20,000 top-up with ₹1,350 interest and ₹40 penal due: DR principal ₹20,000 / CR cash ₹18,610 + interest ₹1,350 + penal ₹40', () => {
    // Worked example: 20,000.00 − 1,350.00 − 40.00 = 18,610.00 paid out; the dues leave the receivables.
    const d = postTopUp({
      ...ctx, payoutId: '00000000-0000-4000-8000-0000000000p1', topUpPaise: 2_000_000n, interestDeductedPaise: 135_000n, penalDeductedPaise: 4_000n,
      sourceAccountCode: 'CASH:MDU',
    });
    expect(d.kind).toBe('TOPUP');
    expect(d.source).toEqual({ type: 'payout', id: '00000000-0000-4000-8000-0000000000p1' });
    expect(d.loanId).toBe(ctx.loanId);
    expect(d.entries.map((e) => [e.accountCode, e.side, e.amountPaise, e.loanId])).toEqual([
      ['LOAN_PRINCIPAL:GRC:GOLD', 'DR', 2_000_000n, ctx.loanId],
      ['CASH:MDU', 'CR', 1_861_000n, ctx.loanId],
      ['INTEREST_RECEIVABLE:GRC:GOLD', 'CR', 135_000n, ctx.loanId],
      ['PENAL_RECEIVABLE:GRC:GOLD', 'CR', 4_000n, ctx.loanId],
    ]);
    expect(isBalanced(d.entries)).toBe(true);
  });

  it('leaves out a deduction of zero (nothing due on the top-up day)', () => {
    const d = postTopUp({ ...ctx, payoutId: 'p', topUpPaise: 500_000n, interestDeductedPaise: 0n, penalDeductedPaise: 0n, sourceAccountCode: 'BANK:x' });
    expect(d.entries.map((e) => [e.accountCode, e.side, e.amountPaise])).toEqual([
      ['LOAN_PRINCIPAL:GRC:GOLD', 'DR', 500_000n], ['BANK:x', 'CR', 500_000n],
    ]);
  });

  it('refuses a top-up that pays nothing out, or negative figures', () => {
    const base = { ...ctx, payoutId: 'p', sourceAccountCode: 'CASH:MDU' };
    expect(() => postTopUp({ ...base, topUpPaise: 100_000n, interestDeductedPaise: 100_000n, penalDeductedPaise: 0n })).toThrow(/more than/i);
    expect(() => postTopUp({ ...base, topUpPaise: 0n, interestDeductedPaise: 0n, penalDeductedPaise: 0n })).toThrow(/more than zero/i);
    expect(() => postTopUp({ ...base, topUpPaise: 100_000n, interestDeductedPaise: -1n, penalDeductedPaise: 0n })).toThrow(/negative/i);
  });
});

describe('postRenewal', () => {
  it('moves the carried principal from the old loan to the new one: DR new ₹90,000 / CR old ₹90,000 (same account, two loans)', () => {
    const d = postRenewal({
      ...ctx, newLoanId: '00000000-0000-4000-8000-000000000002', newSubHead: 'GRC0002', renewalInEventId: '00000000-0000-4000-8000-0000000000e1',
      principalPaise: 9_000_000n,
    });
    expect(d.kind).toBe('RENEWAL');
    expect(d.source).toEqual({ type: 'loan_event', id: '00000000-0000-4000-8000-0000000000e1' });
    expect(d.loanId).toBe('00000000-0000-4000-8000-000000000002');
    expect(d.entries.map((e) => [e.accountCode, e.side, e.amountPaise, e.loanId])).toEqual([
      ['LOAN_PRINCIPAL:GRC:GOLD', 'DR', 9_000_000n, '00000000-0000-4000-8000-000000000002'],
      ['LOAN_PRINCIPAL:GRC:GOLD', 'CR', 9_000_000n, ctx.loanId],
    ]);
    expect(d.narration).toContain('GRC0001');
    expect(d.narration).toContain('GRC0002');
    expect(isBalanced(d.entries)).toBe(true);
  });

  it('refuses nothing to carry', () => {
    expect(() => postRenewal({ ...ctx, newLoanId: 'n', newSubHead: 'X', renewalInEventId: 'e', principalPaise: 0n })).toThrow(/more than zero/i);
  });
});
