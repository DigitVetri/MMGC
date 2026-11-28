import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { amountInWords, indianNumberWords } from './words';

// Inverse of indianNumberWords, written independently for the property test: reads the words back into a number.
const UNITS: Record<string, bigint> = {
  Zero: 0n, One: 1n, Two: 2n, Three: 3n, Four: 4n, Five: 5n, Six: 6n, Seven: 7n, Eight: 8n, Nine: 9n, Ten: 10n,
  Eleven: 11n, Twelve: 12n, Thirteen: 13n, Fourteen: 14n, Fifteen: 15n, Sixteen: 16n, Seventeen: 17n, Eighteen: 18n,
  Nineteen: 19n, Twenty: 20n, Thirty: 30n, Forty: 40n, Fifty: 50n, Sixty: 60n, Seventy: 70n, Eighty: 80n, Ninety: 90n,
};
const SCALES: Record<string, bigint> = { Hundred: 100n, Thousand: 1000n, Lakh: 100_000n, Crore: 10_000_000n };

function wordsToNumber(words: string): bigint {
  // Stack-based: a scale word multiplies everything since the last larger scale (crore after crore nests: "One Lakh Crore").
  let total = 0n;
  let current = 0n;
  const parts: { value: bigint; scale: bigint }[] = [];
  for (const w of words.split(' ')) {
    if (w in UNITS) current += UNITS[w]!;
    else if (w in SCALES) {
      const s = SCALES[w]!;
      let group = current;
      current = 0n;
      while (parts.length > 0 && parts[parts.length - 1]!.scale <= s) group += parts.pop()!.value;
      parts.push({ value: group * s, scale: s });
    } else throw new Error(`unknown word ${w}`);
  }
  for (const p of parts) total += p.value;
  return total + current;
}

describe('indianNumberWords', () => {
  it.each([
    [0n, 'Zero'],
    [7n, 'Seven'],
    [15n, 'Fifteen'],
    [40n, 'Forty'],
    [99n, 'Ninety Nine'],
    [100n, 'One Hundred'],
    [101n, 'One Hundred One'],
    [1000n, 'One Thousand'],
    [59_010n, 'Fifty Nine Thousand Ten'],
    [1_00_000n, 'One Lakh'],
    [2_81_000n, 'Two Lakh Eighty One Thousand'],
    [99_99_999n, 'Ninety Nine Lakh Ninety Nine Thousand Nine Hundred Ninety Nine'],
    [1_00_00_000n, 'One Crore'],
    [1_23_45_678n, 'One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight'],
    [1_00_00_00_000n, 'One Hundred Crore'],
    [1_00_000_00_00_000n, 'One Lakh Crore'],
  ])('%s → %s', (n, words) => {
    expect(indianNumberWords(n)).toBe(words);
  });

  it('refuses negative numbers', () => {
    expect(() => indianNumberWords(-1n)).toThrow(RangeError);
  });

  it('property: reading the words back gives the number', () => {
    fc.assert(fc.property(fc.bigInt({ min: 0n, max: 10n ** 18n }), (n) => wordsToNumber(indianNumberWords(n)) === n), { numRuns: 2000 });
  });

  it('property: single spaces, capitalised words, never Million/Billion', () => {
    fc.assert(fc.property(fc.bigInt({ min: 0n, max: 10n ** 18n }), (n) => {
      const w = indianNumberWords(n);
      return !/\s{2}|^\s|\s$/.test(w) && w.split(' ').every((x) => /^[A-Z][a-z]+$/.test(x)) && !/Million|Billion/.test(w);
    }), { numRuns: 1000 });
  });
});

describe('amountInWords (paise → Indian words)', () => {
  it.each([
    [0n, 'Rupees Zero Only'],
    [100n, 'Rupees One Only'],
    [28_100_000n, 'Rupees Two Lakh Eighty One Thousand Only'],
    [5_901_000n, 'Rupees Fifty Nine Thousand Ten Only'],
    [12_345_678_90n, 'Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Ninety Paise Only'],
    [50n, 'Fifty Paise Only'],
    [101n, 'Rupees One and One Paise Only'],
  ])('%s paise → %s', (paise, words) => {
    expect(amountInWords(paise)).toBe(words);
  });

  it('refuses negative amounts', () => {
    expect(() => amountInWords(-100n)).toThrow(RangeError);
  });

  it('property: rupees and paise both read back exactly', () => {
    fc.assert(fc.property(fc.bigInt({ min: 0n, max: 10n ** 17n }), (paise) => {
      const w = amountInWords(paise);
      if (!w.endsWith(' Only')) return false;
      const m = /^(?:Rupees (.+?))?(?: and )?(?:(\b[A-Z][a-z]+(?: [A-Z][a-z]+)?) Paise)? Only$/.exec(w);
      if (!m) return false;
      const rupees = m[1] ? wordsToNumber(m[1]) : 0n;
      const p = m[2] ? wordsToNumber(m[2]) : 0n;
      return rupees * 100n + p === paise && p < 100n;
    }), { numRuns: 2000 });
  });
});
