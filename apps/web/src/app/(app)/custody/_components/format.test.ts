import { describe, expect, it } from 'vitest';
import { ageMessage, grams, istDay, istDayTime, liveDifference, signedGrams } from './format';

describe('custody screen formats', () => {
  it('weights and signed differences', () => {
    expect(grams(10_250)).toBe('10.250 g');
    expect(signedGrams(-120)).toBe('−0.120 g');
    expect(signedGrams(50)).toBe('+0.050 g');
    expect(signedGrams(0)).toBe('0.000 g');
  });
  it('IST dates as "1 Dec 2026" (never ISO)', () => {
    // 1 Dec 2026 20:00 UTC = 2 Dec 2026 01:30 IST.
    expect(istDay(new Date('2026-12-01T20:00:00Z'))).toBe('2 Dec 2026');
    expect(istDayTime(new Date('2026-12-01T09:00:00Z'))).toBe('1 Dec 2026, 14:30');
  });
  it('ages', () => {
    expect(ageMessage(5)).toEqual(['minutes', { n: 5 }]);
    expect(ageMessage(130)).toEqual(['hours', { h: 2, m: 10 }]);
    expect(ageMessage(1440 + 180)).toEqual(['days', { d: 1, h: 3 }]);
  });
  it('the live difference freezes exactly beyond the tolerance (worked examples: reference 10.250 g)', () => {
    // tolerance 0: 10.250 matches; 10.130 is −120 mg → freezes; 10.251 is +1 mg → freezes.
    expect(liveDifference('10.250', 10_250, 0)).toEqual({ differenceMg: 0, freezes: false });
    expect(liveDifference('10.130', 10_250, 0)).toEqual({ differenceMg: -120, freezes: true });
    expect(liveDifference('10.251', 10_250, 0)).toEqual({ differenceMg: 1, freezes: true });
    // tolerance 10 mg: ±10 is within (no freeze), ±11 freezes.
    expect(liveDifference('10.240', 10_250, 10)).toEqual({ differenceMg: -10, freezes: false });
    expect(liveDifference('10.261', 10_250, 10)).toEqual({ differenceMg: 11, freezes: true });
    // Not a weight yet (strict: no commas, at most 3 decimals) → no readout.
    for (const bad of ['', '10.2501', '10,250', 'abc', '0']) expect(liveDifference(bad, 10_250, 0)).toBeNull();
  });
});
