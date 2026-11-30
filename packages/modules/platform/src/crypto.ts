import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { normaliseAadhaar, normalisePan, normalizeMobile } from '@mmgc/domain';

function key(): Buffer {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error('APP_ENCRYPTION_KEY is not set');
  const k = Buffer.from(raw, 'base64');
  if (k.length !== 32) throw new Error('APP_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  return k;
}

/**
 * AES-256-GCM.
 * - Without `aad`: v1.<iv>.<tag>.<ciphertext> (base64url) — Stage 1 format (TOTP secrets).
 * - With `aad`: v2.<iv>.<tag>.<ciphertext>, authenticated with the associated data (binds the value to its row,
 *   e.g. vaultAad(customerId, kind)); it decrypts only with the same `aad`.
 */
export function encryptSecret(plain: string, aad?: string): string {
  if (aad !== undefined && aad === '') throw new Error('associated data must not be empty');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  if (aad !== undefined) cipher.setAAD(Buffer.from(aad, 'utf8'));
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [aad === undefined ? 'v1' : 'v2', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), enc.toString('base64url')].join('.');
}

/**
 * Reads v1 and v2. A v2 secret needs the same `aad` it was written with. When `aad` is given the payload must be v2:
 * a v1 (unbound) ciphertext is refused, so a value copied from another row can never be read as this row's (no downgrade).
 */
export function decryptSecret(payload: string, aad?: string): string {
  const [v, iv, tag, data] = payload.split('.');
  if ((v !== 'v1' && v !== 'v2') || !iv || !tag || !data) throw new Error('Unknown secret format');
  if (v === 'v2' && !aad) throw new Error('This secret needs its associated data to decrypt');
  if (v === 'v1' && aad !== undefined) throw new Error('This secret was not bound to its associated data; refusing to decrypt');
  const ivBuf = Buffer.from(iv, 'base64url');
  const tagBuf = Buffer.from(tag, 'base64url');
  if (ivBuf.length !== 12) throw new Error('Invalid secret: bad IV length');
  if (tagBuf.length !== 16) throw new Error('Invalid secret: bad auth tag length');
  const decipher = createDecipheriv('aes-256-gcm', key(), ivBuf, { authTagLength: 16 });
  if (v === 'v2') decipher.setAAD(Buffer.from(aad!, 'utf8'));
  decipher.setAuthTag(tagBuf);
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export type LookupKind = 'AADHAAR' | 'PAN' | 'BANK_ACCOUNT' | 'UPI_ID' | 'PHONE';

function lookupKey(): Buffer {
  const raw = process.env.APP_LOOKUP_KEY;
  if (!raw) throw new Error('APP_LOOKUP_KEY is not set');
  const k = Buffer.from(raw, 'base64');
  if (k.length < 32) throw new Error('APP_LOOKUP_KEY must be at least 32 bytes, base64-encoded');
  if (raw === process.env.APP_ENCRYPTION_KEY) throw new Error('APP_LOOKUP_KEY must be different from APP_ENCRYPTION_KEY');
  return k;
}

/** The canonical form hashed by lookupHash (exported for tests and the importer). */
export function normaliseLookupValue(kind: LookupKind, value: string): string {
  let v: string;
  switch (kind) {
    case 'AADHAAR': v = normaliseAadhaar(value); break;
    case 'PAN': v = normalisePan(value); break;
    case 'BANK_ACCOUNT': v = value.replace(/[\s-]+/g, '').toUpperCase(); break;
    case 'UPI_ID': v = value.trim().toLowerCase(); break;
    case 'PHONE': {
      const m = normalizeMobile(value);
      if (!m) throw new Error('Not a 10-digit mobile number');
      v = m;
      break;
    }
  }
  if (v === '') throw new Error('Nothing to hash');
  return v;
}

/** HMAC-SHA256 (APP_LOOKUP_KEY) of `kind:normalised value`, hex. Finds duplicates without decrypting or storing the value. */
export function lookupHash(kind: LookupKind, value: string): string {
  return createHmac('sha256', lookupKey()).update(`${kind}:${normaliseLookupValue(kind, value)}`).digest('hex');
}

/**
 * HMAC-SHA256 (APP_LOOKUP_KEY) of `purpose:value`, hex. For fingerprints of personal data that must not be guessable
 * by hashing candidates (e.g. the idempotency payload hash). `purpose` separates uses of the key.
 */
export function keyedHash(purpose: string, value: string): string {
  return createHmac('sha256', lookupKey()).update(`${purpose}:${value}`).digest('hex');
}
