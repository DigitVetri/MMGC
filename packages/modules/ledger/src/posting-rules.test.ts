import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { accountCode, isBalanced } from '@mmgc/domain';
import { postDisbursal, postOpeningBalance } from './posting-rules';

const LOAN = '11111111-1111-4111-8111-111111111111';
const disbursal = {
  loanId: LOAN, subHead: 'GRC0001', concernId: 'c0', concernCode: 'GRC', loanType: 'GOLD' as const, branchId: 'b0',
  businessDate: '2026-11-28', amountPaise: 2_500_000n, sourceAccountCode: 'CASH:HO', payoutId: 'p0',
};
const opening = {
  loanId: LOAN, subHead: 'GRC 5970', concernId: 'c0', concernCode: 'GRC', loanType: 'GOLD' as const, branchId: 'b0',
  businessDate: '2026-04-01', principalPaise: 10_000_000n, interestPaise: 123_456n, loanEventId: 'e0',
};

describe('postDisbursal', () => {
  it('debits loan principal of the concern + type and credits the payout source, both tagged with the loan', () => {
    const d = postDisbursal(disbursal);
    expect(d).toMatchObject({
      kind: 'DISBURSAL', businessDate: '2026-11-28', branchId: 'b0', concernId: 'c0', loanId: LOAN, source: { type: 'payout', id: 'p0' },
    });
    expect(d.entries).toEqual([
      { accountCode: accountCode.loanPrincipal('GRC', 'GOLD'), side: 'DR', amountPaise: 2_500_000n, loanId: LOAN, memo: null },
      { accountCode: 'CASH:HO', side: 'CR', amountPaise: 2_500_000n, loanId: LOAN, memo: null },
    ]);
    expect(d.narration).toContain('GRC0001');
    expect(isBalanced(d.entries)).toBe(true);
  });
  it('refuses a zero or negative amount', () => {
    expect(() => postDisbursal({ ...disbursal, amountPaise: 0n })).toThrow(/more than zero/);
    expect(() => postDisbursal({ ...disbursal, amountPaise: -5n })).toThrow(/more than zero/);
  });
  it('is balanced for every positive amount (property)', () => {
    fc.assert(fc.property(fc.bigInt({ min: 1n, max: 10n ** 15n }), (amountPaise) => isBalanced(postDisbursal({ ...disbursal, amountPaise }).entries)));
  });
});

describe('postOpeningBalance', () => {
  it('debits principal and interest receivable and credits opening equity for the sum', () => {
    const d = postOpeningBalance(opening);
    expect(d).toMatchObject({ kind: 'OPENING_BALANCE', businessDate: '2026-04-01', loanId: LOAN, source: { type: 'loan_event', id: 'e0' } });
    expect(d.entries).toEqual([
      { accountCode: 'LOAN_PRINCIPAL:GRC:GOLD', side: 'DR', amountPaise: 10_000_000n, loanId: LOAN, memo: null },
      { accountCode: 'INTEREST_RECEIVABLE:GRC:GOLD', side: 'DR', amountPaise: 123_456n, loanId: LOAN, memo: null },
      { accountCode: 'OPENING_EQUITY:GRC', side: 'CR', amountPaise: 10_123_456n, loanId: LOAN, memo: null },
    ]);
  });
  it('leaves out a zero line', () => {
    expect(postOpeningBalance({ ...opening, interestPaise: 0n }).entries.map((e) => e.accountCode)).toEqual(['LOAN_PRINCIPAL:GRC:GOLD', 'OPENING_EQUITY:GRC']);
    expect(postOpeningBalance({ ...opening, principalPaise: 0n }).entries.map((e) => e.accountCode)).toEqual(['INTEREST_RECEIVABLE:GRC:GOLD', 'OPENING_EQUITY:GRC']);
  });
  it('refuses nothing to post and negative amounts', () => {
    expect(() => postOpeningBalance({ ...opening, principalPaise: 0n, interestPaise: 0n })).toThrow(/nothing to post/i);
    expect(() => postOpeningBalance({ ...opening, interestPaise: -1n })).toThrow(/negative/);
  });
  it('is balanced for any non-negative amounts with a positive sum (property)', () => {
    fc.assert(fc.property(fc.bigInt({ min: 0n, max: 10n ** 14n }), fc.bigInt({ min: 0n, max: 10n ** 14n }), (p, i) => {
      fc.pre(p + i > 0n);
      return isBalanced(postOpeningBalance({ ...opening, principalPaise: p, interestPaise: i }).entries);
    }));
  });
});
