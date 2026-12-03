import { describe, expect, it } from 'vitest';
import { computeLtvBps, ltvBandFor, ltvBandsSchema } from './ltv';

const bands = { safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 10500, criticalBelowBps: 11000 };

describe('ltv', () => {
  it('computes LTV in basis points, half-up', () => {
    expect(computeLtvBps(14100n, 10000n)).toBe(14100);
    expect(computeLtvBps(2n, 3n)).toBe(6667);
    expect(computeLtvBps(100n, 0n)).toBeNull();
  });
  it('maps to the 5 bands (below 90 / 90-100 / 100-105 / 105-110 / 110+, product owner 1 Dec 2026)', () => {
    expect(ltvBandFor(8999, bands)).toBe('SAFE');
    expect(ltvBandFor(9000, bands)).toBe('WATCH');
    expect(ltvBandFor(9999, bands)).toBe('WATCH');
    expect(ltvBandFor(10000, bands)).toBe('HIGH');
    expect(ltvBandFor(10499, bands)).toBe('HIGH');
    expect(ltvBandFor(10500, bands)).toBe('CRITICAL');
    expect(ltvBandFor(10999, bands)).toBe('CRITICAL');
    expect(ltvBandFor(11000, bands)).toBe('HIGH_CRITICAL');
  });
  it('requires increasing thresholds', () => {
    expect(ltvBandsSchema.safeParse(bands).success).toBe(true);
    expect(ltvBandsSchema.safeParse({ ...bands, watchBelowBps: 8000 }).success).toBe(false);
    expect(ltvBandsSchema.safeParse({ ...bands, criticalBelowBps: 10500 }).success).toBe(false);
    const { criticalBelowBps: _omit, ...threeLimits } = bands;
    expect(ltvBandsSchema.safeParse(threeLimits).success).toBe(false);
  });
});
