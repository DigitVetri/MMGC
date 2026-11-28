// Owner: T1. Server side of the Aadhaar QR scanner: QR text (camera) or a file (upload) → decoded + verified result.
import 'server-only';
import {
  QrUploadError, convertAadhaarPhoto, decodeQrFromUpload, matchAadhaarMobile, readAadhaarQr, uidaiCertificates,
} from '@mmgc/kyc';
import type { AadhaarScanResult, AadhaarScanSource } from '@/components/aadhaar/scan-types';

export interface ScanInput {
  /** Text read by the browser camera. */
  qrText?: string | null;
  /** An uploaded photo or PDF. */
  file?: { bytes: Uint8Array; type: string } | null;
  /** Optional typed mobile to compare with the QR's mobile hash. */
  mobile?: string | null;
}

/**
 * Never throws for bad input. Never returns the QR text unless it is a Secure QR (the old XML QR carries the full
 * Aadhaar number and is dropped here). Nothing is stored or logged.
 */
export async function scanAadhaar(input: ScanInput): Promise<AadhaarScanResult> {
  const source: AadhaarScanSource = input.file ? 'UPLOAD' : 'CAMERA';
  let qrText = input.qrText ?? '';
  if (input.file) {
    try {
      const found = await decodeQrFromUpload(input.file.bytes, input.file.type);
      if (!found) return { ok: false, source, reason: 'NO_QR_FOUND' };
      qrText = found;
    } catch (e) {
      if (e instanceof QrUploadError) return { ok: false, source, reason: e.code };
      throw e;
    }
  }

  const certificates = uidaiCertificates();
  const read = readAadhaarQr(qrText, { certificatesPem: certificates });
  if (!read.ok) return { ok: false, source, reason: read.reason };
  const { decoded, signature } = read;

  const verified = signature === 'VALID';
  let photo: { mime: 'image/jpeg' | 'image/webp'; dataUrl: string } | null = null;
  let photoFailed = false;
  // The photo decoder only ever sees a photo UIDAI signed: an unverified QR's bytes are attacker-controlled.
  if (verified && decoded.photoJp2) {
    try {
      const out = await convertAadhaarPhoto(decoded.photoJp2);
      photo = { mime: out.mime, dataUrl: `data:${out.mime};base64,${Buffer.from(out.bytes).toString('base64')}` };
    } catch {
      photoFailed = true; // the photo is optional: staff take a new one
    }
  }

  return {
    ok: true,
    source,
    qrText: qrText.trim(),
    status: verified ? 'VERIFIED' : 'UNVERIFIED',
    unverifiedReason: verified ? null : certificates.length === 0 ? 'NO_CERTIFICATE' : 'BAD_SIGNATURE',
    data: decoded.data,
    photo,
    photoFailed,
    mobileMatch: input.mobile ? matchAadhaarMobile(input.mobile, decoded) : null,
  };
}
