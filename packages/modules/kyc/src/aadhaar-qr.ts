// Owner: T1 (Aadhaar Secure QR).
import type { MobileMatchResult } from '@mmgc/domain';
import { notImplemented } from './not-implemented';

/** Decoded Secure QR text fields (UIDAI Secure QR V2+; 0xFF-delimited after decompression). */
export interface AadhaarQrData {
  /** 'V2', 'V3' … (from the first field); null for the oldest secure format. */
  version: string | null;
  /** Reference id: last 4 Aadhaar digits + timestamp. Never the full Aadhaar number. */
  referenceId: string;
  /** First 4 characters of referenceId (stored as customers.aadhaar_last4). */
  aadhaarLast4: string;
  name: string;
  /** YYYY-MM-DD, or null if the QR has an unreadable date. */
  dob: string | null;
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
  /** True when the QR carries a mobile hash (email/mobile indicator 1 or 3). */
  hasMobileHash: boolean;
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

/** big decimal string -> bytes -> gunzip -> fields. Throws on malformed input. Pure. */
export function decodeSecureQr(_qrText: string): AadhaarQrDecoded {
  return notImplemented('T1', 'decodeSecureQr');
}

/** RSA-SHA256 over signedBytes with any of the given PEM certificates / public keys. Pure. */
export function verifySecureQrSignature(_decoded: AadhaarQrDecoded, _certificatesPem: readonly string[]): AadhaarQrSignature {
  return notImplemented('T1', 'verifySecureQrSignature');
}

/** The bundled UIDAI certificate(s), rotatable via config (T1 decides: setting key or env path). */
export function uidaiCertificates(): string[] {
  return notImplemented('T1', 'uidaiCertificates');
}

/** decode + verify in one step; never throws for bad input (returns ok:false). */
export function readAadhaarQr(_qrText: string, _opts?: { certificatesPem?: readonly string[] }): AadhaarQrResult {
  return notImplemented('T1', 'readAadhaarQr');
}

/**
 * Typed mobile vs the QR's mobile hash: SHA-256(mobile [+ share code rules]) repeated per the last digit of the
 * reference id (0/1 -> once), compared to mobileHashHex. NOT_IN_QR when the QR has no mobile hash.
 */
export function matchAadhaarMobile(_mobile: string, _decoded: AadhaarQrDecoded): MobileMatchResult {
  return notImplemented('T1', 'matchAadhaarMobile');
}

/** JPEG 2000 -> JPEG (or WebP) for storage as the customer's PHOTO document. Server-side. */
export async function convertAadhaarPhoto(_jp2: Uint8Array): Promise<{ mime: 'image/jpeg' | 'image/webp'; bytes: Uint8Array }> {
  return notImplemented('T1', 'convertAadhaarPhoto');
}

/** Finds and reads a QR code in an uploaded photo or PDF page; null when none is found. Server-side. */
export async function decodeQrFromUpload(_bytes: Uint8Array, _mime: string): Promise<string | null> {
  return notImplemented('T1', 'decodeQrFromUpload');
}
