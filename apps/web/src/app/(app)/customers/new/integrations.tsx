'use client';
/*
 * Integration seams for the registration wizard (T7 wires these at merge; nothing else in the wizard changes):
 *  - AadhaarCameraScanner: mount T1's camera scanner here; call `onQrText(qrText)` with the raw Secure QR text it read.
 *    The wizard sends that text to the server, which decodes + verifies it (readAadhaarQr) — at each step and at save.
 *  - uploadRegistrationDocuments: after the customer is saved, send the captured PAN / passbook / cheque images to
 *    T3's upload route (multipart, documents.upload). Until then the images stay unsent and staff are told to upload
 *    them from the customer's Documents tab.
 */

export interface AadhaarCameraScannerProps {
  onQrText: (qrText: string) => void;
}

/** Placeholder until T1's scanner is wired: renders nothing (the handheld-scanner box and manual entry still work). */
export function AadhaarCameraScanner(_props: AadhaarCameraScannerProps) {
  return null;
}

export type RegistrationDocumentType = 'PAN' | 'PASSBOOK' | 'CHEQUE';
export interface CapturedDocument {
  type: RegistrationDocumentType;
  file: File;
}

export interface UploadOutcome {
  /** False while no upload route is wired. */
  available: boolean;
  uploaded: number;
  failed: number;
}

export async function uploadRegistrationDocuments(_customerId: string, docs: CapturedDocument[]): Promise<UploadOutcome> {
  return { available: false, uploaded: 0, failed: docs.length };
}
