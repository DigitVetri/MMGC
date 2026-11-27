import { describe, expect, it } from 'vitest';
import { computeLtvBps, ltvBandFor, ltvBandsSchema } from './ltv';

const bands = { safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 12000 };

describe('ltv', () => {
  it('computes LTV in basis points, half-up', () => {
    expect(computeLtvBps(14100n, 10000n)).toBe(14100);
    expect(computeLtvBps(2n, 3n)).toBe(6667);
    expect(computeLtvBps(100n, 0n)).toBeNull();
  });
  it('maps to bands like the Collections Desk (below 90 / 90-100 / 100-120 / 120+)', () => {
    expect(ltvBandFor(8999, bands)).toBe('SAFE');
    expect(ltvBandFor(9000, bands)).toBe('WATCH');
    expect(ltvBandFor(10000, bands)).toBe('HIGH');
    expect(ltvBandFor(11999, bands)).toBe('HIGH');
    expect(ltvBandFor(12000, bands)).toBe('CRITICAL');
  });
  it('requires increasing thresholds', () => {
    expect(ltvBandsSchema.safeParse(bands).success).toBe(true);
    expect(ltvBandsSchema.safeParse({ ...bands, watchBelowBps: 8000 }).success).toBe(false);
  });
});
