import { afterEach, describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, lookupHash, randomToken, sha256Hex } from './crypto';

describe('crypto', () => {
  const original = process.env.APP_ENCRYPTION_KEY;
  afterEach(() => {
    if (original === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = original;
  });
  it('throws on a missing or wrong-length key', () => {
    delete process.env.APP_ENCRYPTION_KEY;
    expect(() => encryptSecret('x')).toThrow(/not set/);
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(16).toString('base64');
    expect(() => encryptSecret('x')).toThrow(/32 bytes/);
  });
  it('rejects a malformed IV or tag length', () => {
    const [v, iv, tag, data] = encryptSecret('secret').split('.');
    expect(() => decryptSecret([v, Buffer.alloc(8).toString('base64url'), tag, data].join('.'))).toThrow();
    expect(() => decryptSecret([v, iv, Buffer.alloc(4).toString('base64url'), data].join('.'))).toThrow();
  });
  it('round-trips and uses a fresh IV each time', () => {
    const a = encryptSecret('JBSWY3DPEHPK3PXP');
    const b = encryptSecret('JBSWY3DPEHPK3PXP');
    expect(a).not.toBe(b);
    expect(a.startsWith('v1.')).toBe(true);
    expect(decryptSecret(a)).toBe('JBSWY3DPEHPK3PXP');
  });
  it('detects tampering', () => {
    const parts = encryptSecret('secret').split('.');
    parts[3] = Buffer.from('xxxxxx').toString('base64url');
    expect(() => decryptSecret(parts.join('.'))).toThrow();
  });
  it('hashes and makes random tokens', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('crypto v2 (associated data)', () => {
  it('binds the ciphertext to its associated data', () => {
    const c = encryptSecret('234123412346', 'kyc:cust-1:AADHAAR');
    expect(c.startsWith('v2.')).toBe(true);
    expect(decryptSecret(c, 'kyc:cust-1:AADHAAR')).toBe('234123412346');
    expect(() => decryptSecret(c, 'kyc:cust-2:AADHAAR')).toThrow();
    expect(() => decryptSecret(c)).toThrow(/associated data/);
  });
  it('still reads v1 secrets without associated data', () => {
    const v1 = encryptSecret('JBSWY3DPEHPK3PXP');
    expect(v1.startsWith('v1.')).toBe(true);
    expect(decryptSecret(v1)).toBe('JBSWY3DPEHPK3PXP');
  });
  it('refuses a v1 secret when associated data is expected (no downgrade to unbound ciphertext)', () => {
    const v1 = encryptSecret('234123412346');
    expect(() => decryptSecret(v1, 'kyc:cust-1:AADHAAR')).toThrow(/associated data/);
  });
  it('refuses empty associated data and unknown versions', () => {
    expect(() => encryptSecret('x', '')).toThrow(/associated data/);
    expect(() => decryptSecret('v3.a.b.c')).toThrow(/Unknown secret format/);
  });
});

describe('lookupHash', () => {
  const original = process.env.APP_LOOKUP_KEY;
  afterEach(() => {
    if (original === undefined) delete process.env.APP_LOOKUP_KEY;
    else process.env.APP_LOOKUP_KEY = original;
  });
  it('is a keyed hash: stable, hex, and different per kind and key', () => {
    const a = lookupHash('PAN', 'ABCPE1234F');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(lookupHash('PAN', 'ABCPE1234F')).toBe(a);
    expect(lookupHash('BANK_ACCOUNT', 'ABCPE1234F')).not.toBe(a);
    expect(a).not.toBe(sha256Hex('ABCPE1234F'));
    process.env.APP_LOOKUP_KEY = Buffer.alloc(32, 7).toString('base64');
    expect(lookupHash('PAN', 'ABCPE1234F')).not.toBe(a);
  });
  it('normalises the value first', () => {
    expect(lookupHash('PAN', ' abcpe 1234f')).toBe(lookupHash('PAN', 'ABCPE1234F'));
    expect(lookupHash('AADHAAR', '2341 2341 2346')).toBe(lookupHash('AADHAAR', '234123412346'));
    expect(lookupHash('PHONE', '+91 98765 43210')).toBe(lookupHash('PHONE', '9876543210'));
    expect(lookupHash('BANK_ACCOUNT', '1234 5678 9012')).toBe(lookupHash('BANK_ACCOUNT', '123456789012'));
  });
  it('refuses a value that is not a phone number for PHONE, and an empty value', () => {
    expect(() => lookupHash('PHONE', '12345')).toThrow();
    expect(() => lookupHash('PAN', '  ')).toThrow();
  });
  it('needs APP_LOOKUP_KEY of at least 32 bytes, different from the encryption key', () => {
    delete process.env.APP_LOOKUP_KEY;
    expect(() => lookupHash('PAN', 'X')).toThrow(/APP_LOOKUP_KEY is not set/);
    process.env.APP_LOOKUP_KEY = Buffer.alloc(16).toString('base64');
    expect(() => lookupHash('PAN', 'X')).toThrow(/32 bytes/);
    process.env.APP_LOOKUP_KEY = process.env.APP_ENCRYPTION_KEY;
    expect(() => lookupHash('PAN', 'X')).toThrow(/different/);
  });
});
