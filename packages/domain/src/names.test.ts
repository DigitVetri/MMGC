import { describe, expect, it } from 'vitest';
import { NAME_MATCH_THRESHOLD, nameSimilarity, normaliseName } from './names';

describe('normaliseName', () => {
  it('lower-cases, drops punctuation, honorifics and extra spaces', () => {
    expect(normaliseName('  Mr. R.  KUMAR ')).toBe('r kumar');
    expect(normaliseName('Smt. Lakshmi-Devi')).toBe('lakshmi devi');
    expect(normaliseName('Thiru S.Murugan')).toBe('s murugan');
    expect(normaliseName('')).toBe('');
  });
  it('keeps Tamil script letters', () => {
    expect(normaliseName('  முருகன் ')).toBe('முருகன்');
  });
});

describe('nameSimilarity', () => {
  it('is 1 for the same name written differently', () => {
    expect(nameSimilarity('R. Kumar', 'KUMAR R')).toBe(1);
    expect(nameSimilarity('Mr Kumar', 'kumar')).toBe(1);
  });
  it('scores initials against full words highly', () => {
    expect(nameSimilarity('R Kumar', 'Ramasamy Kumar')).toBeGreaterThanOrEqual(NAME_MATCH_THRESHOLD);
  });
  it('scores small spelling differences highly', () => {
    expect(nameSimilarity('Lakshmi', 'Laxmi')).toBeGreaterThanOrEqual(0.8);
    expect(nameSimilarity('Dheepak', 'Deepak')).toBeGreaterThanOrEqual(NAME_MATCH_THRESHOLD);
  });
  it('scores different people low', () => {
    expect(nameSimilarity('Kumar', 'Selvi')).toBeLessThan(0.5);
    expect(nameSimilarity('Anand Raj', 'Priya Devi')).toBeLessThan(0.5);
  });
  it('is 0 when either side is empty, symmetric and within 0..1', () => {
    expect(nameSimilarity('', 'Kumar')).toBe(0);
    const pairs: [string, string][] = [['Murugan S', 'S Murugesan'], ['Anitha', 'Anita K'], ['A B C', 'C']];
    for (const [a, b] of pairs) {
      const s = nameSimilarity(a, b);
      expect(s).toBe(nameSimilarity(b, a));
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(1);
    }
  });
});
