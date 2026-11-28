import { describe, expect, it } from 'vitest';
import { MASKED, isSensitiveKey, toAuditJson } from './audit';

describe('isSensitiveKey (D2 denylist)', () => {
  it.each([
    'pin', 'pinHash', 'starterPin', 'oldPin', 'totp', 'totpSecretEnc', 'token', 'sessionToken', 'secret', 'secrets', 'clientSecret',
    'aadhaar', 'aadhaarNumber', 'aadhaarLast4', 'aadhaar_number', 'pan', 'panNumber', 'account', 'accountNumber', 'bankAccount',
    'mobileHash', 'mobile_hash', 'PIN', 'AADHAAR',
    // T0 review: common spellings, acronym runs and more secret words
    'aadhar', 'aadharNo', 'AADHARNO', 'aadhar_number', 'adhaarNumber', 'uid', 'uidNumber', 'password', 'newPassword', 'otp', 'otpCode',
    'ciphertext', 'totpSecretCiphertext', 'acNo', 'accNo', 'acctNo', 'ac_no', 'PANNo', 'PANNumber', 'panNo', 'PAN_NO', 'customerPANNo',
  ])('masks %s', (k) => expect(isSensitiveKey(k)).toBe(true));
  it.each(['pinned', 'company', 'panel', 'spinner', 'name', 'mobile', 'amount', 'accountant', 'tokenizer', 'totals', 'phone',
    'guide', 'fluid', 'acceptedAt', 'accent', 'notes', 'topic', 'spotPrice', 'ACTIVE', 'CID', 'subHead'])(
    'keeps %s', (k) => expect(isSensitiveKey(k)).toBe(false),
  );
});

describe('toAuditJson', () => {
  it('masks sensitive values at any depth and keeps the rest', () => {
    expect(toAuditJson({
      name: 'Kumar', pinned: true, amount: 12n, starterPin: '123456',
      kyc: { aadhaarNumber: '234123412346', last4: '2346' },
      list: [{ panNumber: 'ABCPE1234F', ok: 1 }],
      totpSecret: { nested: 'x' },
      bankAccount: null,
    })).toEqual({
      name: 'Kumar', pinned: true, amount: '12', starterPin: MASKED,
      kyc: { aadhaarNumber: MASKED, last4: '2346' },
      list: [{ panNumber: MASKED, ok: 1 }],
      totpSecret: MASKED,
      bankAccount: null,
    });
  });
  it('scrubs a valid 12-digit Aadhaar number from any value, even under a harmless key', () => {
    expect(toAuditJson({ value: '234123412346', note: 'Aadhaar 2341 2341 2346 seen', other: '2341-2341-2346' }))
      .toEqual({ value: MASKED, note: `Aadhaar ${MASKED} seen`, other: MASKED });
    // Not Verhoeff-valid, or not 12 digits: kept (amounts, phone numbers, loan numbers).
    expect(toAuditJson({ a: '234123412345', b: '9876543210', c: 'GRC 5970', d: '123456789012345' }))
      .toEqual({ a: '234123412345', b: '9876543210', c: 'GRC 5970', d: '123456789012345' });
  });
  it('never scrubs a Verhoeff-valid 12-digit run that sits inside a hex hash or id', () => {
    const hash = `ab234123412346cd${'e'.repeat(48)}`;
    expect(toAuditJson({ hash, id: 'x234123412346', tail: '234123412346y' })).toEqual({ hash, id: 'x234123412346', tail: '234123412346y' });
  });
  it('scrubs a PAN-shaped value from any value', () => {
    expect(toAuditJson({ value: 'ABCPE1234F', note: 'pan abcpe1234f given' })).toEqual({ value: MASKED, note: `pan ${MASKED} given` });
  });
  it('keeps undefined as null and plain values as they are', () => {
    expect(toAuditJson(undefined)).toBeNull();
    expect(toAuditJson('x')).toBe('x');
    expect(toAuditJson([1n, 'a'])).toEqual(['1', 'a']);
  });
});
