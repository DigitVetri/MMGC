import { describe, expect, it } from 'vitest';
import { formatShareBps, parseSharePercent } from './share';

describe('nominee share percent', () => {
  it('parses a percentage with up to 2 decimals into basis points, exactly', () => {
    expect(parseSharePercent('50')).toBe(5000);
    expect(parseSharePercent(' 33.33 ')).toBe(3333);
    expect(parseSharePercent('0.01')).toBe(1);
    expect(parseSharePercent('100')).toBe(10000);
    expect(parseSharePercent('12.5')).toBe(1250);
  });
  it('rejects anything else', () => {
    for (const bad of ['', '0', '0.00', '100.01', '101', '1.234', '-5', 'abc', '1e2', '50%']) expect(parseSharePercent(bad)).toBeNull();
  });
  it('formats basis points back to a short percentage', () => {
    expect(formatShareBps(5000)).toBe('50');
    expect(formatShareBps(3333)).toBe('33.33');
    expect(formatShareBps(1250)).toBe('12.5');
    expect(formatShareBps(1)).toBe('0.01');
  });
});
