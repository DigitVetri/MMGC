import { afterEach, describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, randomToken, sha256Hex } from './crypto';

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
