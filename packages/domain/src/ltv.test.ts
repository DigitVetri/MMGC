import { describe, expect, it } from 'vitest';
import { computeLtvBps } from './ltv';

describe('ltv', () => {
  it('computes LTV in basis points, half-up', () => {
    expect(computeLtvBps(14100n, 10000n)).toBe(14100);
    expect(computeLtvBps(2n, 3n)).toBe(6667);
    expect(computeLtvBps(100n, 0n)).toBeNull();
  });
});
