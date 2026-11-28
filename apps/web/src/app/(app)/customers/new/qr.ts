import 'server-only';
import type { AadhaarQrOutcome } from '@mmgc/customers';
import type { Gender, MobileMatchResult } from '@mmgc/domain';
import { matchAadhaarMobile, readAadhaarQr, type AadhaarQrDecoded } from '@mmgc/kyc';
import type { QrSummary } from './wizard-model';

export type QrReadFailure = 'NOT_SECURE_QR' | 'OLD_XML_QR' | 'CORRUPT' | 'UNAVAILABLE';
export type QrRead = { ok: true; decoded: AadhaarQrDecoded; summary: QrSummary } | { ok: false; reason: QrReadFailure };

const GENDER: Record<string, Gender> = { M: 'MALE', F: 'FEMALE', T: 'OTHER' };

/**
 * Decodes + verifies the Secure QR text on the server (T1's readAadhaarQr). The QR text stays in the browser's memory
 * between steps and is sent again with the save, so the verified status is always re-derived here, never trusted
 * from the form. 'UNAVAILABLE' = the reader threw (e.g. not wired yet) — staff continue manually.
 */
export function readQr(qrText: string): QrRead {
  if (qrText.length > 20_000) return { ok: false, reason: 'CORRUPT' };
  let r;
  try {
    r = readAadhaarQr(qrText);
  } catch {
    return { ok: false, reason: 'UNAVAILABLE' };
  }
  if (!r.ok) return { ok: false, reason: r.reason };
  const d = r.decoded.data;
  return {
    ok: true,
    decoded: r.decoded,
    summary: {
      status: r.signature === 'VALID' ? 'VERIFIED' : 'UNVERIFIED',
      name: d.name, dob: d.dob, gender: d.gender ? GENDER[d.gender] ?? null : null, careOf: d.careOf, address: d.address,
      pincode: d.pincode, aadhaarLast4: d.aadhaarLast4, hasMobileHash: d.hasMobileHash,
    },
  };
}

export function qrOutcome(read: QrRead): AadhaarQrOutcome | null {
  return read.ok ? { status: read.summary.status, scannedAt: new Date() } : null;
}

export function mobileMatch(read: QrRead | null, phone: string): MobileMatchResult {
  if (!read?.ok) return 'UNCHECKED';
  try {
    return matchAadhaarMobile(phone, read.decoded);
  } catch {
    return 'UNCHECKED';
  }
}
