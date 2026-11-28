import { describe, expect, it } from 'vitest';
import {
  isValidAadhaar, isValidBankAccount, isValidIfsc, isValidPan, isValidPincode, maskAadhaar, maskAccount, maskPan,
  normaliseAadhaar, normaliseIfsc, normalisePan,
} from './kyc-format';

describe('IFSC', () => {
  it.each(['SBIN0001234', 'hdfc0ABC123', ' ICIC0000001 '])('accepts %j', (v) => expect(isValidIfsc(v)).toBe(true));
  it.each(['SBIN1001234', 'SBI0001234', 'SBIN00012345', '', '1234056789A'])('rejects %j', (v) => expect(isValidIfsc(v)).toBe(false));
  it('normalises to upper case without spaces', () => expect(normaliseIfsc(' sbin 0001234 ')).toBe('SBIN0001234'));
});

describe('PAN', () => {
  it.each(['ABCPE1234F', 'abcpe1234f', ' ABCPE 1234 F '])('accepts %j', (v) => expect(isValidPan(v)).toBe(true));
  it.each(['ABCPE12345', 'ABCP1234F', '', 'A1CPE1234F'])('rejects %j', (v) => expect(isValidPan(v)).toBe(false));
  it('normalises', () => expect(normalisePan(' abcpe 1234f')).toBe('ABCPE1234F'));
});

describe('Aadhaar', () => {
  // 234123412346 has a valid Verhoeff check digit (public test number).
  it('accepts a 12-digit number with a valid check digit', () => {
    expect(isValidAadhaar('2341 2341 2346')).toBe(true);
  });
  it('rejects a wrong check digit, wrong length, or a leading 0/1', () => {
    expect(isValidAadhaar('234123412345')).toBe(false);
    expect(isValidAadhaar('23412341234')).toBe(false);
    expect(isValidAadhaar('134123412346')).toBe(false);
    expect(isValidAadhaar('abcd')).toBe(false);
  });
  it('normalises spaces and dashes away', () => expect(normaliseAadhaar('2341-2341 2346')).toBe('234123412346'));
});

describe('pincode and bank account', () => {
  it('pincode is 6 digits not starting with 0', () => {
    expect(isValidPincode('641001')).toBe(true);
    expect(isValidPincode('041001')).toBe(false);
    expect(isValidPincode('64100')).toBe(false);
  });
  it('bank account is 9 to 18 digits', () => {
    expect(isValidBankAccount('123456789')).toBe(true);
    expect(isValidBankAccount('1234 5678 9012')).toBe(true);
    expect(isValidBankAccount('12345678')).toBe(false);
    expect(isValidBankAccount('1234567890123456789')).toBe(false);
  });
});

describe('masks', () => {
  it('Aadhaar shows only the last 4 digits, from the full number or the last 4', () => {
    expect(maskAadhaar('234123412346')).toBe('XXXX XXXX 2346');
    expect(maskAadhaar('2346')).toBe('XXXX XXXX 2346');
    expect(maskAadhaar('')).toBe('XXXX XXXX XXXX');
  });
  it('PAN shows only the last 4 characters', () => {
    expect(maskPan('ABCPE1234F')).toBe('XXXXXX234F');
    expect(maskPan('234F')).toBe('XXXXXX234F');
  });
  it('account shows only the last 4 digits', () => {
    expect(maskAccount('123456789012')).toBe('XXXX9012');
    expect(maskAccount('9012')).toBe('XXXX9012');
  });
});
