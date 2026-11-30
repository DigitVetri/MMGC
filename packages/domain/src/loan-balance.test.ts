import { describe, expect, it } from 'vitest';
import { LoanEventError, openingBalancePayloadSchema, type LoanEventLike } from './loan-balance';
import { openingBalanceOf } from './loan-figures';

const ob = (over: Partial<LoanEventLike> = {}): LoanEventLike => ({
  seq: 1,
  kind: 'OPENING_BALANCE',
  eventDate: '2026-11-01',
  principalPaise: 28_100_000n,
  interestPaise: 5_901_000n,
  payload: { monthsDue: 7, lastPaidDate: '2026-04-01', lastPaidPaise: '843000' },
  ...over,
});

describe('openingBalanceOf (the sheet balance inside loanBalance — loan-figures.test.ts covers the derivation)', () => {
  it('takes pending principal and interest from the opening balance (no penal)', () => {
    expect(openingBalanceOf([ob()])).toEqual({
      principalPaise: 28_100_000n, interestPaise: 5_901_000n, penalPaise: 0n, totalPaise: 34_001_000n, asOf: '2026-11-01', monthsDue: 7,
      lastPaidDate: '2026-04-01', lastPaidPaise: 843_000n,
    });
  });
  it('accepts missing optional payload fields', () => {
    const b = openingBalanceOf([ob({ payload: { monthsDue: null, lastPaidDate: null, lastPaidPaise: null } })]);
    expect(b.monthsDue).toBeNull();
    expect(b.lastPaidPaise).toBeNull();
  });
  it('refuses no event, a second opening balance, a negative amount, a bad payload or another kind', () => {
    expect(() => openingBalanceOf([])).toThrow(LoanEventError);
    expect(() => openingBalanceOf([ob(), ob({ seq: 2 })])).toThrow(LoanEventError);
    expect(() => openingBalanceOf([ob({ principalPaise: -1n })])).toThrow(LoanEventError);
    expect(() => openingBalanceOf([ob({ payload: { monthsDue: -1 } })])).toThrow(LoanEventError);
    expect(() => openingBalanceOf([ob(), ob({ seq: 2, kind: 'PAYMENT' })])).toThrow(LoanEventError);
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
