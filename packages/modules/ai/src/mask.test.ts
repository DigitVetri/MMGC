import { describe, expect, it } from 'vitest';
import { maskSample, maskSamples } from './mask';

describe('maskSample (spec §1: AI sees masked samples only)', () => {
  it('shortens names to initials', () => {
    expect(maskSample('Kumar Ramasamy', 'NAME')).toBe('K. R.');
    expect(maskSample('  r. kumar ', 'NAME')).toBe('R. K.');
  });
  it('turns digits of phone, Aadhaar and account into X', () => {
    expect(maskSample('98765 43210', 'PHONE')).toBe('XXXXX XXXXX');
    expect(maskSample('2341-2341-2346', 'AADHAAR')).toBe('XXXX-XXXX-XXXX');
    expect(maskSample('001234567890', 'ACCOUNT')).toBe('XXXXXXXXXXXX');
  });
  it('masks every character of a PAN', () => expect(maskSample('ABCPE1234F', 'PAN')).toBe('XXXXXXXXXX'));
  it('keeps amounts and dates', () => {
    expect(maskSample('2,81,000.50', 'AMOUNT')).toBe('2,81,000.50');
    expect(maskSample('15/03/2026', 'DATE')).toBe('15/03/2026');
  });
  describe('AUTO (column kind not known yet)', () => {
    it.each([
      ['2,81,000', '2,81,000'],
      ['281000', '281000'],
      ['59010.50', '59010.50'],
      ['15/03/2026', '15/03/2026'],
      ['2026-03-15', '2026-03-15'],
      ['15-Mar-26', '15-Mar-26'],
      ['', ''],
      ['₹12,34,56,789', '₹12,34,56,789'],
      ['Rs. 123456789', 'Rs. 123456789'],
      ['12,34,56,789', '12,34,56,789'],
      ['123456789.50', '123456789.50'],
      ['1,234,567', '1,234,567'],
    ])('keeps %j', (v, out) => expect(maskSample(v)).toBe(out));
    it.each([
      ['9876543210', 'XXXXXXXXXX'],
      ['234123412346', 'XXXXXXXXXXXX'],
      ['ABCPE1234F', 'XXXXXXXXXX'],
      ['Kumar Ramasamy', 'K. R.'],
      ['12, Gandhi Street', 'XX, G. S.'],
      ['GRC 5970', 'G. XXXX'],
      // T0 review: long digit runs are masked unless clearly money (₹/Rs, decimals, Indian grouping).
      ['234,123,412,346', 'XXX,XXX,XXX,XXX'],
      ['123456789', 'XXXXXXXXX'],
      ['98765,43210', 'XXXXX,XXXXX'],
    ])('masks %j', (v, out) => expect(maskSample(v)).toBe(out));
  });
  it('maskSamples masks each column and keeps at most n non-empty samples', () => {
    expect(maskSamples({ NAME: ['Kumar R', '', 'Selvi', 'Anand', 'Ravi'] }, 3)).toEqual({ NAME: ['K. R.', 'S.', 'A.'] });
  });
});
