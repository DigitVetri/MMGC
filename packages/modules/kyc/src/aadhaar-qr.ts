// Owner: T1 (Aadhaar Secure QR).
/*
 * UIDAI Aadhaar **Secure QR** — decoder, signature check and mobile check.
 *
 * Reference: UIDAI "Secure QR Code Specification" (Aadhaar offline verification; the 2019 secure-QR format and its
 * 2022 revision that adds the "V2" version field). Field order below is cross-checked against the open-source
 * anon-aadhaar implementation (npm @anon-aadhaar/core, `IdFields` / `extractPhoto`), which parses real V2 QRs.
 *
 * Reading the QR (both formats):
 *   1. The QR text is one big base-10 integer. Convert it to a big-endian byte array.
 *   2. Decompress it. The spec says GZip (1f 8b); some generators use a zlib stream (78 xx) — both are accepted.
 *   3. The last 256 bytes are the signature: RSA PKCS#1 v1.5 with SHA-256 ("SHA256withRSA", 2048-bit UIDAI key)
 *      over every byte before it (signedBytes = text fields + photo + hashes).
 *   4. The text fields are separated by byte 255 (0xFF), read as ISO-8859-1 (latin1), as UIDAI's reference readers do.
 *
 * Text field order — V2 (first field is the version, "V2"). Any other version field (V1, V3 …) is rejected as CORRUPT
 * until its layout is known:
 *   0 version · 1 email/mobile indicator · 2 reference id · 3 name · 4 date of birth · 5 gender · 6 care of
 *   7 district · 8 landmark · 9 house · 10 location · 11 pincode · 12 post office · 13 state · 14 street
 *   15 sub-district · 16 VTC · 17 last 4 digits of mobile                    → the photo starts after the 18th 0xFF
 * Oldest secure format (no version field): the same list without "version" and without "last 4 of mobile",
 *   i.e. 0 indicator · 1 reference id · 2 name … 15 VTC                       → the photo starts after the 16th 0xFF
 *
 * Email/mobile indicator: 0 = neither, 1 = email only, 2 = mobile only, 3 = both.
 * After the photo come the 32-byte SHA-256 hashes, ending right before the signature:
 *   3 → […photo][email hash 32][mobile hash 32][signature 256];  2 → […photo][mobile hash][sig];  1 → […photo][email hash][sig]
 *
 * Reference id = last 4 digits of the Aadhaar number + a timestamp (YYYYMMDDHHMMSSsss). So the first 4 characters are
 * the Aadhaar "last 4" (stored as customers.aadhaar_last4). The full Aadhaar number is NOT in the Secure QR.
 *
 * Mobile/email hash rule (spec "hashing logic"): Sha256(Sha256(…(mobile))) — hashed N times, where N is the LAST DIGIT
 * OF THE AADHAAR NUMBER, i.e. referenceId[3] (the 4th character, not the last character of the reference id, which is
 * a timestamp digit). N = 0 or 1 → hashed once. Each round hashes the lowercase hex string of the previous round; the
 * QR stores the final digest as 32 raw bytes. The Secure QR uses no share code (that belongs to the offline XML).
 *
 * Dates are DD-MM-YYYY (DD/MM/YYYY also accepted). Gender is M / F / T.
 * The photo is JPEG 2000 (a raw J2K codestream or a JP2 file) — convert with convertAadhaarPhoto.
 *
 * The oldest Aadhaar QR (before 2018) is plain, unsigned XML (`<PrintLetterBarcodeData uid=… />`) and carries the
 * FULL Aadhaar number: it is recognised (OLD_XML_QR) and never parsed, logged or returned.
 */
import { X509Certificate, createHash, createPublicKey, timingSafeEqual, verify as cryptoVerify, type KeyObject } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { gunzipSync, inflateSync } from 'node:zlib';
import type { MobileMatchResult } from '@mmgc/domain';

/** Decoded Secure QR text fields (UIDAI Secure QR V2+; 0xFF-delimited after decompression). */
export interface AadhaarQrData {
  /** 'V2', 'V3' … (from the first field); null for the oldest secure format. */
  version: string | null;
  /** Reference id: last 4 Aadhaar digits + timestamp. Never the full Aadhaar number. */
  referenceId: string;
  /** First 4 characters of referenceId (stored as customers.aadhaar_last4). */
  aadhaarLast4: string;
  name: string;
  /** YYYY-MM-DD, or null if the QR has an unreadable date (or only a year). */
  dob: string | null;
  /**
   * Year of birth: from the full date, or from a year-only DOB field ("1980" — UIDAI prints only the year for some
   * residents). Null when neither is readable or the year is implausible (before 1900 or in the future).
   */
  yearOfBirth: number | null;
  /** 'M' | 'F' | 'T' as printed. */
  gender: 'M' | 'F' | 'T' | null;
  careOf: string;
  house: string;
  street: string;
  landmark: string;
  location: string;
  vtc: string;
  postOffice: string;
  subDistrict: string;
  district: string;
  state: string;
  pincode: string;
  /** Address composed from the parts above, in Indian postal order. */
  address: string;
  /** True when the QR carries a mobile hash (email/mobile indicator 2 or 3). */
  hasMobileHash: boolean;
  /** True when the QR carries an email hash (email/mobile indicator 1 or 3). */
  hasEmailHash: boolean;
}

export interface AadhaarQrDecoded {
  data: AadhaarQrData;
  /** JPEG 2000 photo bytes from the QR (convert with convertAadhaarPhoto); null if absent. */
  photoJp2: Uint8Array | null;
  /** SHA-256 mobile hash (hex) when present. */
  mobileHashHex: string | null;
  /** Bytes covered by the signature and the 256-byte RSA signature itself. */
  signedBytes: Uint8Array;
  signature: Uint8Array;
}

export type AadhaarQrSignature = 'VALID' | 'INVALID';

export type AadhaarQrResult =
  | { ok: true; decoded: AadhaarQrDecoded; signature: AadhaarQrSignature }
  /** NOT_SECURE_QR: not a big-decimal Secure QR; OLD_XML_QR: the old unsigned XML QR; CORRUPT: decode/decompress failed. */
  | { ok: false; reason: 'NOT_SECURE_QR' | 'OLD_XML_QR' | 'CORRUPT' };

export type AadhaarQrErrorCode = 'NOT_SECURE_QR' | 'OLD_XML_QR' | 'CORRUPT';

/** Thrown by decodeSecureQr. The message never contains any of the QR's data. */
export class AadhaarQrError extends Error {
  constructor(readonly code: AadhaarQrErrorCode, message: string) {
    super(message);
    this.name = 'AadhaarQrError';
  }
}

/** A QR holds at most 7,089 digits; anything much longer is not a QR's text. */
export const MAX_QR_TEXT_LENGTH = 8_000;
/** Decompressed Secure QR payloads are a few KB; cap the inflate output so a crafted stream cannot balloon. */
const MAX_DECOMPRESSED_BYTES = 64 * 1024;
const SIGNATURE_BYTES = 256;
const HASH_BYTES = 32;
const DELIMITER = 0xff;

const TEXT_FIELDS = [
  'indicator', 'referenceId', 'name', 'dob', 'gender', 'careOf', 'district', 'landmark', 'house', 'location',
  'pincode', 'postOffice', 'state', 'street', 'subDistrict', 'vtc',
] as const;
type TextField = (typeof TEXT_FIELDS)[number];

const corrupt = () => new AadhaarQrError('CORRUPT', 'The Aadhaar QR could not be read completely. Scan it again.');
const notSecure = () => new AadhaarQrError('NOT_SECURE_QR', 'This QR code is not an Aadhaar Secure QR.');

function looksLikeOldXml(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith('<') && /PrintLetterBarcodeData|<\?xml/i.test(t.slice(0, 200));
}

function bigDecimalToBytes(text: string): Buffer {
  let hex = BigInt(text).toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  return Buffer.from(hex, 'hex');
}

function decompress(bytes: Buffer): Buffer {
  const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const zlib = bytes.length > 1 && (bytes[0]! & 0x0f) === 8 && ((bytes[0]! << 8) | bytes[1]!) % 31 === 0;
  if (!gzip && !zlib) throw notSecure();
  try {
    const opts = { maxOutputLength: MAX_DECOMPRESSED_BYTES };
    return gzip ? gunzipSync(bytes, opts) : inflateSync(bytes, opts);
  } catch {
    throw corrupt();
  }
}

/** Splits the first `count` 0xFF-delimited fields; returns them and the offset just after the last delimiter. */
function splitFields(bytes: Uint8Array, count: number): { fields: string[]; rest: number } {
  const fields: string[] = [];
  let start = 0;
  for (let i = 0; i < count; i++) {
    const end = bytes.indexOf(DELIMITER, start);
    if (end < 0) throw corrupt();
    fields.push(Buffer.from(bytes.buffer, bytes.byteOffset + start, end - start).toString('latin1').trim());
    start = end + 1;
  }
  return { fields, rest: start };
}

function parseDob(raw: string): string | null {
  const m = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(raw);
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  const iso = `${yyyy}-${mm}-${dd}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

function parseYearOfBirth(raw: string, dob: string | null): number | null {
  const y = dob ? Number(dob.slice(0, 4)) : /^\d{4}$/.test(raw.trim()) ? Number(raw.trim()) : null;
  return y !== null && y >= 1900 && y <= new Date().getUTCFullYear() ? y : null;
}

function parseGender(raw: string): AadhaarQrData['gender'] {
  const g = raw.trim().toUpperCase();
  return g === 'M' || g === 'F' || g === 'T' ? g : null;
}

/** House, street, landmark, locality, VTC, post office, sub-district, district, state - PIN; empty and repeated parts dropped. */
function composeAddress(f: Record<TextField, string>): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const p of [f.house, f.street, f.landmark, f.location, f.vtc, f.postOffice, f.subDistrict, f.district, f.state]) {
    const key = p.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    parts.push(p.trim());
  }
  const head = parts.join(', ');
  return f.pincode ? (head ? `${head} - ${f.pincode}` : f.pincode) : head;
}

/** big decimal string -> bytes -> gunzip -> fields. Throws on malformed input. Pure. */
export function decodeSecureQr(qrText: string): AadhaarQrDecoded {
  if (typeof qrText !== 'string') throw notSecure();
  if (looksLikeOldXml(qrText)) {
    throw new AadhaarQrError('OLD_XML_QR', 'This is the old Aadhaar QR, which cannot be verified. Use a newer Aadhaar print or the mAadhaar app.');
  }
  if (qrText.length > MAX_QR_TEXT_LENGTH + 64) throw notSecure(); // bound the work before any regex/BigInt
  const text = qrText.trim();
  if (text.length > MAX_QR_TEXT_LENGTH || !/^\d+$/.test(text)) throw notSecure();

  const payload = decompress(bigDecimalToBytes(text));
  if (payload.length <= SIGNATURE_BYTES) throw corrupt();
  const signedBytes = new Uint8Array(payload.subarray(0, payload.length - SIGNATURE_BYTES));
  const signature = new Uint8Array(payload.subarray(payload.length - SIGNATURE_BYTES));

  // Version field present? ("V2", "V3" …). The oldest format starts directly with the indicator digit.
  const firstEnd = signedBytes.indexOf(DELIMITER);
  if (firstEnd < 0) throw corrupt();
  const first = Buffer.from(signedBytes.subarray(0, firstEnd)).toString('latin1').trim();
  const isVersion = /^V\d{1,3}$/i.test(first);
  if (isVersion && first.toUpperCase() !== 'V2') throw corrupt(); // only the V2 layout is known
  const version = isVersion ? 'V2' : null;
  const count = version ? TEXT_FIELDS.length + 2 : TEXT_FIELDS.length; // + version + last 4 of mobile
  const { fields, rest } = splitFields(signedBytes, count);
  const values = version ? fields.slice(1, 1 + TEXT_FIELDS.length) : fields;
  const f = Object.fromEntries(TEXT_FIELDS.map((k, i) => [k, values[i] ?? ''])) as Record<TextField, string>;

  if (!/^[0-3]$/.test(f.indicator)) throw corrupt();
  if (!/^\d{4}/.test(f.referenceId)) throw corrupt();
  const indicator = Number(f.indicator);
  const hasEmailHash = (indicator & 1) === 1;
  const hasMobileHash = (indicator & 2) === 2;
  const hashBytes = HASH_BYTES * (Number(hasEmailHash) + Number(hasMobileHash));
  const photoEnd = signedBytes.length - hashBytes;
  if (photoEnd < rest) throw corrupt();
  const mobileHashHex = hasMobileHash
    ? Buffer.from(signedBytes.subarray(signedBytes.length - HASH_BYTES)).toString('hex')
    : null;

  return {
    data: {
      version,
      referenceId: f.referenceId,
      aadhaarLast4: f.referenceId.slice(0, 4),
      name: f.name,
      dob: parseDob(f.dob),
      yearOfBirth: parseYearOfBirth(f.dob, parseDob(f.dob)),
      gender: parseGender(f.gender),
      careOf: f.careOf,
      house: f.house,
      street: f.street,
      landmark: f.landmark,
      location: f.location,
      vtc: f.vtc,
      postOffice: f.postOffice,
      subDistrict: f.subDistrict,
      district: f.district,
      state: f.state,
      pincode: f.pincode,
      address: composeAddress(f),
      hasMobileHash,
      hasEmailHash,
    },
    photoJp2: photoEnd > rest ? signedBytes.slice(rest, photoEnd) : null,
    mobileHashHex,
    signedBytes,
    signature,
  };
}

function rsaKey(pem: string): KeyObject | null {
  try {
    const key = createPublicKey(pem); // accepts an X.509 certificate PEM or a SPKI/PKCS#1 public key PEM
    return key.asymmetricKeyType === 'rsa' ? key : null;
  } catch {
    return null;
  }
}

/** RSA-SHA256 over signedBytes with any of the given PEM certificates / public keys. Pure. */
export function verifySecureQrSignature(decoded: AadhaarQrDecoded, certificatesPem: readonly string[]): AadhaarQrSignature {
  if (decoded.signature.length !== SIGNATURE_BYTES) return 'INVALID';
  for (const pem of certificatesPem) {
    const key = rsaKey(pem);
    if (!key) continue;
    try {
      if (cryptoVerify('sha256', decoded.signedBytes, key, decoded.signature)) return 'VALID';
    } catch {
      // a key of the wrong size etc. — try the next certificate
    }
  }
  return 'INVALID';
}

/** Env var naming the UIDAI certificate file(s); several paths may be separated by commas (certificate rotation). */
export const AADHAAR_QR_CERT_ENV = 'AADHAAR_QR_CERT_PEM_PATH';

function pemBlocks(content: string): string[] {
  return content.match(/-----BEGIN (?:CERTIFICATE|PUBLIC KEY|RSA PUBLIC KEY)-----[\s\S]+?-----END (?:CERTIFICATE|PUBLIC KEY|RSA PUBLIC KEY)-----/g) ?? [];
}

/**
 * The synthetic test signer committed in ./testing/fixtures (its private key is public). Never trusted in production,
 * in any form: matched by the SHA-256 of its public key (SPKI DER), so a certificate, a renamed DER file, an SPKI or a
 * PKCS#1 public key are all caught, and by certificate subject. There is no override.
 */
const TEST_SIGNER_SUBJECT = 'MMGC-360 TEST ONLY';
const TEST_SIGNER_SPKI_SHA256 = '25e4496fb1a888af370a814fe4039f1d7065261ccabd81912abc6d9091dc3b95';

function isTestSigner(pem: string): boolean {
  try {
    const spki = createPublicKey(pem).export({ type: 'spki', format: 'der' });
    if (createHash('sha256').update(spki).digest('hex') === TEST_SIGNER_SPKI_SHA256) return true;
  } catch {
    // not a usable key: verification skips it anyway
  }
  if (!pem.includes('CERTIFICATE')) return false;
  try {
    return new X509Certificate(pem).subject.includes(TEST_SIGNER_SUBJECT);
  } catch {
    return false;
  }
}

/** Parsed file contents by path, reused while the file's modification time and size are unchanged. */
const certCache = new Map<string, { stamp: string; pems: string[] }>();
const warned = new Set<string>();
const warnOnce = (key: string, log: () => void) => {
  if (warned.has(key)) return;
  warned.add(key);
  log();
};

function readCertificateFile(path: string): string[] {
  const st = statSync(path);
  const stamp = `${st.mtimeMs}:${st.size}`;
  const hit = certCache.get(path);
  if (hit?.stamp === stamp) return hit.pems;
  const raw = readFileSync(path);
  const blocks = pemBlocks(raw.toString('latin1'));
  const pems = blocks.length ? blocks : [new X509Certificate(raw).toString()];
  certCache.set(path, { stamp, pems });
  return pems;
}

/**
 * The UIDAI certificate(s), rotatable via config: the files named in AADHAAR_QR_CERT_PEM_PATH (comma-separated),
 * cached by path + modification time, so a replaced file is picked up without a restart. Files may be PEM
 * (certificate or public key, several blocks allowed) or DER (UIDAI publishes a `.cer`). Nothing is downloaded: ops
 * installs UIDAI's published certificate. Unset → [] (every QR then reads as "not verified"). In production the
 * committed test signer is always dropped (logged once). E2E uses a throwaway key generated per run instead.
 */
export function uidaiCertificates(): string[] {
  const paths = (process.env[AADHAAR_QR_CERT_ENV] ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  const rejectTestSigner = process.env.NODE_ENV === 'production';
  const out: string[] = [];
  for (const path of paths) {
    let pems: string[];
    try {
      pems = readCertificateFile(path);
    } catch {
      certCache.delete(path);
      warnOnce(`read:${path}`, () => console.warn('[aadhaar-qr] a certificate file in AADHAAR_QR_CERT_PEM_PATH could not be read', { path }));
      continue;
    }
    for (const pem of pems) {
      if (rejectTestSigner && isTestSigner(pem)) {
        warnOnce('test-signer', () => console.error('[aadhaar-qr] the TEST ONLY Secure QR signer certificate is configured in production; it is ignored'));
        continue;
      }
      out.push(pem);
    }
  }
  return out;
}

/** decode + verify in one step; never throws for bad input (returns ok:false). */
export function readAadhaarQr(qrText: string, opts?: { certificatesPem?: readonly string[] }): AadhaarQrResult {
  let decoded: AadhaarQrDecoded;
  try {
    decoded = decodeSecureQr(qrText);
  } catch (e) {
    return { ok: false, reason: e instanceof AadhaarQrError ? e.code : 'CORRUPT' };
  }
  return { ok: true, decoded, signature: verifySecureQrSignature(decoded, opts?.certificatesPem ?? uidaiCertificates()) };
}

/** 10-digit Indian mobile from what staff typed (+91, spaces, dashes, a leading 0 allowed); null if not one. */
function normaliseMobile(input: string): string | null {
  let d = String(input ?? '').replace(/[\s\-()]/g, '');
  if (d.startsWith('+91')) d = d.slice(3);
  else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

/**
 * Typed mobile vs the QR's mobile hash: SHA-256(mobile) repeated per the last Aadhaar digit — referenceId[3]
 * (0/1 -> once), compared to mobileHashHex. No share code in the Secure QR. NOT_IN_QR when the QR has no mobile hash.
 */
export function matchAadhaarMobile(mobile: string, decoded: AadhaarQrDecoded): MobileMatchResult {
  if (!decoded.data.hasMobileHash || !decoded.mobileHashHex) return 'NOT_IN_QR';
  const m = normaliseMobile(mobile);
  if (!m) return 'NO_MATCH';
  const rounds = Math.max(1, Number(decoded.data.referenceId[3] ?? '1') || 1);
  let hex = m;
  for (let i = 0; i < rounds; i++) hex = createHash('sha256').update(hex, 'utf8').digest('hex');
  const a = Buffer.from(hex, 'hex');
  const b = Buffer.from(decoded.mobileHashHex, 'hex');
  return a.length === b.length && timingSafeEqual(a, b) ? 'MATCH' : 'NO_MATCH';
}

export type QrUploadErrorCode = 'UNSUPPORTED_TYPE' | 'TOO_LARGE' | 'PDF_PASSWORD' | 'UNREADABLE' | 'BUSY' | 'TIMEOUT';

/** Thrown by decodeQrFromUpload when the file itself cannot be used (not when it simply has no QR: that is null). */
export class QrUploadError extends Error {
  constructor(readonly code: QrUploadErrorCode) {
    super({
      UNSUPPORTED_TYPE: 'Upload a JPEG, PNG or WebP photo, or a PDF.',
      TOO_LARGE: 'This file is too large. Upload a file under 9.5 MB.',
      PDF_PASSWORD: 'This PDF is protected with a password. Upload a photo of the Aadhaar QR instead.',
      UNREADABLE: 'This file could not be opened. Upload a clear photo of the Aadhaar QR.',
      BUSY: 'Many QR codes are being read right now. Wait a moment and try again.',
      TIMEOUT: 'Reading this file took too long. Upload a smaller, clearer photo of the Aadhaar QR.',
    }[code]);
    this.name = 'QrUploadError';
  }
}

export { zxingReaderWasm } from './zxing-wasm-file';

/** JPEG 2000 -> JPEG (or WebP) for storage as the customer's PHOTO document. Server-side. */
export async function convertAadhaarPhoto(jp2: Uint8Array): Promise<{ mime: 'image/jpeg' | 'image/webp'; bytes: Uint8Array }> {
  const { convertJp2ToJpeg } = await import('./aadhaar-photo');
  return convertJp2ToJpeg(jp2);
}

/** Finds and reads a QR code in an uploaded photo or PDF page; null when none is found. Server-side. */
export async function decodeQrFromUpload(bytes: Uint8Array, mime: string): Promise<string | null> {
  const { findQrInUpload } = await import('./qr-upload');
  return findQrInUpload(bytes, mime);
}
