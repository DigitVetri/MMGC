import { describe, expect, it } from 'vitest';
import { PercentParseError, formatBps, parsePercentToBps } from './percent';

describe('percent', () => {
  it.each([['2.75', 275], ['3', 300], ['0.5', 50], ['18.25', 1825], [' 2.5 % ', 250]])('parses %s', (i, e) => {
    expect(parsePercentToBps(i)).toBe(e);
  });
  it.each(['', '-1', '12.345', 'abc', '1.2.3'])('rejects %j', (i) => {
    expect(() => parsePercentToBps(i)).toThrow(PercentParseError);
  });
  it('formats without trailing zeros', () => {
    expect(formatBps(275)).toBe('2.75%');
    expect(formatBps(300)).toBe('3%');
    expect(formatBps(250)).toBe('2.5%');
    expect(formatBps(5)).toBe('0.05%');
    expect(formatBps(14100)).toBe('141%');
  });
});
