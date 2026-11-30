import { describe, expect, it } from 'vitest';
import { parseGramsStrict } from './appraisal';
import { WeightParseError } from './weight';

describe('parseGramsStrict (appraisal weights)', () => {
  it.each([
    ['12.345', 12_345], ['12', 12_000], ['0.5', 500], ['0.05', 50], ['7.1', 7_100], [' 12.345 ', 12_345], ['12.345g', 12_345],
    ['12.345 g', 12_345], ['1000.000', 1_000_000], ['0012.5', 12_500],
  ])('reads %s as %i mg', (input, mg) => {
    expect(parseGramsStrict(input)).toBe(mg);
  });

  it.each([
    // "12,345" could be 12.345 g (comma as decimal) or 12 kg (thousands): never guess (Stage 1 deferred item).
    ['12,345'], ['1,234.5'], ['12 345'], ['12.3456'], ['-1'], ['+1'], ['.5'], ['12.'], [''], ['  '], ['abc'], ['1e3'], ['12.3.4'], ['१२'],
  ])('refuses %j', (input) => {
    expect(() => parseGramsStrict(input)).toThrow(WeightParseError);
  });

  it('explains a comma in plain English', () => {
    expect(() => parseGramsStrict('12,345')).toThrow('Use a dot for decimals, not a comma');
  });

  it('refuses weights that do not fit a whole number of mg in the database', () => {
    expect(() => parseGramsStrict('2147484')).toThrow(WeightParseError);
    expect(parseGramsStrict('2147483.647')).toBe(2_147_483_647);
  });
});
