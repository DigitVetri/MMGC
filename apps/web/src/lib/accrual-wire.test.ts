import { describe, expect, it } from 'vitest';
import { accrue } from '@mmgc/domain';
import { TEST_SCHEME_CONFIG_V2 } from '@mmgc/db/testing';
import { parseStoredSchemeConfig } from '@mmgc/domain';
import { fromAccrualWire, toAccrualWire } from './accrual-wire';

describe('accrual wire format (server → client)', () => {
  it('round-trips an accrual exactly, with plain strings for money on the wire', () => {
    const a = accrue([{ seq: 1, kind: 'DISBURSAL', eventDate: '2026-01-01', principalPaise: 10_000_000n, interestPaise: 0n, payload: {} }],
      parseStoredSchemeConfig(TEST_SCHEME_CONFIG_V2), '2026-05-20');
    const w = toAccrualWire(a);
    expect(typeof w.totalPaise).toBe('string');
    expect(typeof w.breakdown[0]!.amountPaise).toBe('string');
    expect(JSON.parse(JSON.stringify(w))).toEqual(w); // serialisable
    expect(fromAccrualWire(w)).toEqual(a);
  });
});
