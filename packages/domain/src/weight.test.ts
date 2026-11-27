import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { WeightParseError, formatGrams, parseGrams } from './weight';

describe('weight', () => {
  it.each([['12.345', 12345], ['12', 12000], ['0.1', 100], ['1,920.5', 1920500]])('parses %s g', (i, e) => {
    expect(parseGrams(i)).toBe(e);
  });
  it.each(['', '-1', '1.2345', 'x'])('rejects %j', (i) => {
    expect(() => parseGrams(i)).toThrow(WeightParseError);
  });
  it('formats with 3 decimals and grouping', () => {
    expect(formatGrams(4812000)).toBe('4,812.000 g');
    expect(formatGrams(29000)).toBe('29.000 g');
    expect(formatGrams(5)).toBe('0.005 g');
  });
  it('round-trips', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 10 ** 12 }), (mg) => {
      expect(parseGrams(formatGrams(mg).replace(' g', ''))).toBe(mg);
    }));
  });
});
