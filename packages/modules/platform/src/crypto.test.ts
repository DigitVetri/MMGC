import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, randomToken, sha256Hex } from './crypto';

describe('crypto', () => {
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
