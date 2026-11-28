'use client';
/*
 * Integration seams for the registration wizard (wired by T7):
 *  - AadhaarCameraScanner: T1's camera / upload scanner. A decoded scan hands the raw Secure QR text to `onQrText`;
 *    the wizard sends that text to the server, which decodes + verifies it again (readAadhaarQr) — at each step and at
 *    save — so nothing the browser says about the QR is trusted. A failed scan hands its reason to `onScanFailed`
 *    (the scanner itself shows the message; the wizard offers manual entry).
 *  - uploadRegistrationDocuments: after the customer is saved, each captured PAN / passbook / cheque image goes to T3's
 *    upload route (multipart, documents.upload, one idempotency key per file). Only the file travels; full PAN /
 *    account numbers were already stored in the vault by the registration itself.
 */
import { AadhaarQrScanner } from '@/components/aadhaar/aadhaar-qr-scanner';
import type { AadhaarScanFailure } from '@/components/aadhaar/scan-types';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';

export interface AadhaarCameraScannerProps {
  onQrText: (qrText: string) => void;
  onScanFailed?: (reason: AadhaarScanFailure) => void;
}

export function AadhaarCameraScanner({ onQrText, onScanFailed }: AadhaarCameraScannerProps) {
  return <AadhaarQrScanner onResult={(r) => (r.ok ? onQrText(r.qrText) : onScanFailed?.(r.reason))} />;
}

export type RegistrationDocumentType = 'PAN' | 'PASSBOOK' | 'CHEQUE';
export interface CapturedDocument {
  type: RegistrationDocumentType;
  file: File;
}

export interface UploadOutcome {
  /** True once the upload route is wired (always, since T7). */
  available: boolean;
  uploaded: number;
  failed: number;
}

export const DOCUMENT_UPLOAD_URL = '/api/documents/upload';

async function uploadOne(customerId: string, doc: CapturedDocument): Promise<boolean> {
  const fd = new FormData();
  fd.set('customerId', customerId);
  fd.set('type', doc.type);
  fd.set('file', doc.file, doc.file.name);
  fd.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
  try {
    const res = await fetch(DOCUMENT_UPLOAD_URL, { method: 'POST', body: fd, credentials: 'same-origin' });
    if (!res.ok) return false;
    const body = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    return body?.ok === true;
  } catch {
    return false;
  }
}

/** Uploads one file at a time (the route reads each body in full; parallel 10 MB bodies would only compete). */
export async function uploadRegistrationDocuments(customerId: string, docs: CapturedDocument[]): Promise<UploadOutcome> {
  let uploaded = 0;
  for (const d of docs) if (await uploadOne(customerId, d)) uploaded++;
  return { available: true, uploaded, failed: docs.length - uploaded };
}
