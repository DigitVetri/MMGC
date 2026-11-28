import { describe, expect, it } from 'vitest';
import { CID_PATTERN, formatCid, parseCid } from './customer';

describe('CID', () => {
  it('formats with at least 4 digits', () => {
    expect(formatCid(1)).toBe('CID0001');
    expect(formatCid(187)).toBe('CID0187');
    expect(formatCid(12345)).toBe('CID12345');
  });
  it('rejects a non-positive or non-integer number', () => {
    expect(() => formatCid(0)).toThrow(RangeError);
    expect(() => formatCid(1.5)).toThrow(RangeError);
  });
  it('parses a CID (case and spaces forgiven) or returns null', () => {
    expect(parseCid('CID0187')).toBe(187);
    expect(parseCid(' cid 0187 ')).toBe(187);
    expect(parseCid('CID187')).toBeNull();
    expect(parseCid('0187')).toBeNull();
    expect(parseCid('CIDABCD')).toBeNull();
  });
  it('the pattern matches the database check', () => {
    expect(CID_PATTERN.test('CID0001')).toBe(true);
    expect(CID_PATTERN.test('CID001')).toBe(false);
  });
});
