import { describe, expect, it } from 'vitest';
import { LoanEventError, deriveLoanBalance, openingBalancePayloadSchema, type LoanEventLike } from './loan-balance';

const ob = (over: Partial<LoanEventLike> = {}): LoanEventLike => ({
  seq: 1,
  kind: 'OPENING_BALANCE',
  eventDate: '2026-11-01',
  principalPaise: 28_100_000n,
  interestPaise: 5_901_000n,
  payload: { monthsDue: 7, lastPaidDate: '2026-04-01', lastPaidPaise: '843000' },
  ...over,
});

describe('deriveLoanBalance', () => {
  it('is zero with no events', () => {
    expect(deriveLoanBalance([])).toEqual({
      principalPaise: 0n, interestPaise: 0n, totalPaise: 0n, asOf: null, monthsDue: null, lastPaidDate: null, lastPaidPaise: null,
    });
  });
  it('takes pending principal and interest from the opening balance', () => {
    expect(deriveLoanBalance([ob()])).toEqual({
      principalPaise: 28_100_000n,
      interestPaise: 5_901_000n,
      totalPaise: 34_001_000n,
      asOf: '2026-11-01',
      monthsDue: 7,
      lastPaidDate: '2026-04-01',
      lastPaidPaise: 843_000n,
    });
  });
  it('accepts missing optional payload fields', () => {
    const b = deriveLoanBalance([ob({ payload: { monthsDue: null, lastPaidDate: null, lastPaidPaise: null } })]);
    expect(b.monthsDue).toBeNull();
    expect(b.lastPaidPaise).toBeNull();
  });
  it('refuses a second opening balance, a negative amount, a bad payload or a kind not supported yet', () => {
    expect(() => deriveLoanBalance([ob(), ob({ seq: 2 })])).toThrow(LoanEventError);
    expect(() => deriveLoanBalance([ob({ principalPaise: -1n })])).toThrow(LoanEventError);
    expect(() => deriveLoanBalance([ob({ payload: { monthsDue: -1 } })])).toThrow(LoanEventError);
    expect(() => deriveLoanBalance([ob(), ob({ seq: 2, kind: 'PAYMENT' })])).toThrow(/not supported/);
  });
  it('orders by seq regardless of input order', () => {
    expect(() => deriveLoanBalance([ob({ seq: 2, kind: 'PAYMENT' }), ob({ seq: 1 })])).toThrow(/not supported/);
  });
});

describe('openingBalancePayloadSchema', () => {
  it('stores paise as canonical strings and dates as YYYY-MM-DD', () => {
    expect(openingBalancePayloadSchema.safeParse({ monthsDue: 3, lastPaidDate: '2026-02-30', lastPaidPaise: null }).success).toBe(false);
    expect(openingBalancePayloadSchema.safeParse({ monthsDue: 3, lastPaidDate: null, lastPaidPaise: '01' }).success).toBe(false);
    expect(openingBalancePayloadSchema.parse({ monthsDue: 0, lastPaidDate: '2026-02-28', lastPaidPaise: '0' })).toEqual({
      monthsDue: 0, lastPaidDate: '2026-02-28', lastPaidPaise: '0',
    });
  });
});
