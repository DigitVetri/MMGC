import { describe, expect, it } from 'vitest';
import { ISSUE_CODES, quoteValue } from './issue-codes';
import { fakeAadhaar } from './testing/sheets';

describe('issue messages never carry identity numbers', () => {
  it('quoteValue scrubs Aadhaar, PAN-shaped words and long digit runs, and trims long values', () => {
    expect(quoteValue(`aadhaar ${fakeAadhaar(5)}`)).not.toContain(fakeAadhaar(5));
    expect(quoteValue('ABCPE1234F')).toBe('"***"');
    expect(quoteValue('call 9876543210')).toBe('"call XXXXXXXXXX"');
    expect(quoteValue('HOUSE')).toBe('"HOUSE"');
    expect(quoteValue('x'.repeat(60))).toHaveLength(42);
  });
  it('every code has a fix and a data-free AI description; blockers say whether they can be accepted', () => {
    for (const [code, info] of Object.entries(ISSUE_CODES)) {
      expect(info.fix, code).toMatch(/\w/);
      expect(info.about, code).not.toMatch(/\d{6,}/);
    }
    expect(ISSUE_CODES.MISSING_CID.canAccept).toBe(false);
    expect(ISSUE_CODES.SUBTOTAL_MISMATCH.canAccept).toBe(true);
  });
});
