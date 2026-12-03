// Track C: the closure / part-release postings clear only a rounding difference left on the loan's interest
// receivable after its settling payment (the money itself is A's PAYMENT posting). Pure and balanced.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { accountCode, isBalanced } from '@mmgc/domain';
import { postClosure, postPartRelease } from './posting-rules-closing';

const LOAN = '11111111-1111-4111-8111-111111111111';
const ctx = {
  loanId: LOAN, subHead: 'GRC0001', concernId: 'c0', concernCode: 'GRC', loanType: 'GOLD' as const, branchId: 'b0', businessDate: '2026-12-02',
};
const ROUNDING = accountCode.rounding('GRC');
const RECEIVABLE = accountCode.interestReceivable('GRC', 'GOLD');

describe('postClosure', () => {
  it('posts nothing when the payment left nothing on the receivable', () => {
    expect(postClosure({ ...ctx, closureEventId: 'e1', roundingPaise: 0n, roundingAccountCode: ROUNDING })).toBeNull();
    expect(postClosure({ ...ctx, closureEventId: 'e1', roundingPaise: 0n, roundingAccountCode: null })).toBeNull();
  });
  it('a few paise still on the receivable (DR balance): DR rounding / CR interest receivable, for this loan, sourced by the CLOSURE event', () => {
    const d = postClosure({ ...ctx, closureEventId: 'e1', roundingPaise: 37n, roundingAccountCode: ROUNDING })!;
    expect(d).toMatchObject({ kind: 'CLOSURE', businessDate: '2026-12-02', branchId: 'b0', concernId: 'c0', loanId: LOAN, source: { type: 'loan_event', id: 'e1' } });
    expect(d.entries).toEqual([
      { accountCode: ROUNDING, side: 'DR', amountPaise: 37n, loanId: LOAN, memo: 'Rounding cleared' },
      { accountCode: RECEIVABLE, side: 'CR', amountPaise: 37n, loanId: LOAN, memo: 'Rounding cleared' },
    ]);
    expect(d.narration).toContain('GRC0001');
  });
  it('a receivable short by a few paise (CR balance): DR interest receivable / CR rounding', () => {
    const d = postClosure({ ...ctx, closureEventId: 'e1', roundingPaise: -12n, roundingAccountCode: ROUNDING })!;
    expect(d.entries.map((e) => [e.accountCode, e.side, e.amountPaise])).toEqual([[RECEIVABLE, 'DR', 12n], [ROUNDING, 'CR', 12n]]);
  });
  it('needs the rounding account when there is something to clear', () => {
    expect(() => postClosure({ ...ctx, closureEventId: 'e1', roundingPaise: 5n, roundingAccountCode: null })).toThrow(/rounding account/);
  });
  it('is balanced and never posts interest income (AM-17 (4)) for any difference', () => {
    fc.assert(fc.property(fc.bigInt({ min: -99n, max: 99n }).filter((x) => x !== 0n), (r) => {
      const d = postClosure({ ...ctx, closureEventId: 'e1', roundingPaise: r, roundingAccountCode: ROUNDING })!;
      expect(isBalanced(d.entries)).toBe(true);
      expect(d.entries.some((e) => e.accountCode.startsWith('INTEREST_INCOME'))).toBe(false);
    }));
  });
});

describe('postPartRelease', () => {
  it('moves no money by itself (its payment is a PAYMENT)', () => {
    expect(postPartRelease({ ...ctx, partReleaseEventId: 'e2', roundingPaise: 0n, roundingAccountCode: null })).toBeNull();
  });
  it('clears a rounding difference like the closure, as a PART_RELEASE posting', () => {
    const d = postPartRelease({ ...ctx, partReleaseEventId: 'e2', roundingPaise: 3n, roundingAccountCode: ROUNDING })!;
    expect(d).toMatchObject({ kind: 'PART_RELEASE', source: { type: 'loan_event', id: 'e2' } });
    expect(isBalanced(d.entries)).toBe(true);
  });
});
