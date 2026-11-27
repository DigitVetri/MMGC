import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  MoneyParseError, divCeil, divHalfUp, divRound, formatINR, formatINRShort, parseRupees, percentOf,
} from './money';

describe('parseRupees', () => {
  it.each([
    ['25200', 2520000n],
    ['25,200.50', 2520050n],
    ['₹ 1,23,456.78', 12345678n],
    ['0.5', 50n],
    ['7', 700n],
    ['-10.25', -1025n],
  ])('parses %s', (input, expected) => {
    expect(parseRupees(input)).toBe(expected);
  });

  it.each(['', '   ', 'abc', '1.234', '1..2', '--5', '12a', '.5'])('rejects %j', (input) => {
    expect(() => parseRupees(input)).toThrow(MoneyParseError);
  });
});

describe('formatINR', () => {
  it('uses Indian digit grouping', () => {
    expect(formatINR(12345678n)).toBe('₹1,23,456.78');
    expect(formatINR(1847380200n)).toBe('₹1,84,73,802');
    expect(formatINR(99900n)).toBe('₹999');
    expect(formatINR(100000n)).toBe('₹1,000');
  });
  it('hides zero paise in auto mode, shows them in always mode', () => {
    expect(formatINR(2520000n)).toBe('₹25,200');
    expect(formatINR(2520000n, { paise: 'always' })).toBe('₹25,200.00');
  });
  it('rounds half-up in never mode', () => {
    expect(formatINR(2520050n, { paise: 'never' })).toBe('₹25,201');
    expect(formatINR(2520049n, { paise: 'never' })).toBe('₹25,200');
  });
  it('handles small, zero and negative values', () => {
    expect(formatINR(5n)).toBe('₹0.05');
    expect(formatINR(0n)).toBe('₹0');
    expect(formatINR(-1025n)).toBe('-₹10.25');
    expect(formatINR(2520050n, { symbol: false })).toBe('25,200.50');
  });
  it('round-trips with parseRupees for any amount', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: -(10n ** 15n), max: 10n ** 15n }), (p) => {
        expect(parseRupees(formatINR(p, { paise: 'always' }))).toBe(p);
      }),
    );
  });
});

describe('formatINRShort', () => {
  it('uses Cr and L for large amounts', () => {
    expect(formatINRShort(64830000000n)).toBe('₹64.83 Cr');
    expect(formatINRShort(1250000000n)).toBe('₹1.25 Cr');
    expect(formatINRShort(125000000n)).toBe('₹12.50 L');
    expect(formatINRShort(5901000n)).toBe('₹59,010');
    expect(formatINRShort(-125000000n)).toBe('-₹12.50 L');
  });
});

describe('division and rounding', () => {
  it('divHalfUp and divCeil', () => {
    expect(divHalfUp(105n, 10n)).toBe(11n);
    expect(divHalfUp(104n, 10n)).toBe(10n);
    expect(divCeil(101n, 10n)).toBe(11n);
    expect(divCeil(100n, 10n)).toBe(10n);
  });
  it('divRound PAISA rounds half-up to the paisa', () => {
    expect(divRound(1050n, 100n, 'PAISA')).toBe(11n);
    expect(divRound(1049n, 100n, 'PAISA')).toBe(10n);
  });
  it('divRound RUPEE rounds half-up to the rupee', () => {
    expect(divRound(14950n, 1n, 'RUPEE')).toBe(15000n);
    expect(divRound(14949n, 1n, 'RUPEE')).toBe(14900n);
  });
  it('divRound RUPEE_UP rounds up to the next rupee', () => {
    expect(divRound(14901n, 1n, 'RUPEE_UP')).toBe(15000n);
    expect(divRound(15000n, 1n, 'RUPEE_UP')).toBe(15000n);
  });
  it('divRound is symmetric for negative values', () => {
    expect(divRound(-1050n, 100n, 'PAISA')).toBe(-11n);
  });
  it('rejects a non-positive divisor', () => {
    expect(() => divRound(1n, 0n, 'PAISA')).toThrow(RangeError);
  });
});

describe('percentOf', () => {
  it("matches MMGC's real loan: ₹2,81,000 at 3% a month for 7 months = ₹59,010", () => {
    const monthly = percentOf(28100000n, 300, 'PAISA');
    expect(monthly).toBe(843000n);
    expect(formatINR(monthly * 7n)).toBe('₹59,010');
  });
  it('2.75% of ₹4,68,000 = ₹12,870', () => {
    expect(percentOf(46800000n, 275, 'PAISA')).toBe(1287000n);
  });
});
