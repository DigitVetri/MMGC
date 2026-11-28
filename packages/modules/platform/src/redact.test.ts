import { describe, expect, it } from 'vitest';
import { MASKED, isSensitiveKey, toAuditJson } from './audit';

describe('isSensitiveKey (D2 denylist)', () => {
  it.each([
    'pin', 'pinHash', 'starterPin', 'oldPin', 'totp', 'totpSecretEnc', 'token', 'sessionToken', 'secret', 'secrets', 'clientSecret',
    'aadhaar', 'aadhaarNumber', 'aadhaarLast4', 'aadhaar_number', 'pan', 'panNumber', 'account', 'accountNumber', 'bankAccount',
    'mobileHash', 'mobile_hash', 'PIN', 'AADHAAR',
  ])('masks %s', (k) => expect(isSensitiveKey(k)).toBe(true));
  it.each(['pinned', 'company', 'panel', 'spinner', 'name', 'mobile', 'amount', 'accountant', 'tokenizer', 'totals', 'phone'])(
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
  it('keeps undefined as null and plain values as they are', () => {
    expect(toAuditJson(undefined)).toBeNull();
    expect(toAuditJson('x')).toBe('x');
    expect(toAuditJson([1n, 'a'])).toEqual(['1', 'a']);
  });
});
