// Owner: T1. The result the Aadhaar QR scanner hands to its caller (e.g. T2's registration wizard). Client-safe.
import type { MobileMatchResult } from '@mmgc/domain';
import type { AadhaarQrData } from '@mmgc/kyc';

export type AadhaarScanSource = 'CAMERA' | 'UPLOAD';

/** Why a scan gave no usable Secure QR. The QR decoder's reasons, plus the upload reader's. */
export type AadhaarScanFailure =
  | 'NOT_SECURE_QR' | 'OLD_XML_QR' | 'CORRUPT'
  | 'NO_QR_FOUND' | 'UNSUPPORTED_TYPE' | 'TOO_LARGE' | 'PDF_PASSWORD' | 'UNREADABLE'
  /** The server's decoders are all in use (try again shortly) / the file took too long to read. */
  | 'BUSY' | 'TIMEOUT';

export type AadhaarScanResult =
  | {
      ok: true;
      source: AadhaarScanSource;
      /**
       * The QR's text (big decimal). Send it back with the registration form: the server must re-run
       * readAadhaarQr(qrText) itself and never trust `status` from the browser. It holds no full Aadhaar number.
       */
      qrText: string;
      /** customers.aadhaar_qr_status for this scan. */
      status: 'VERIFIED' | 'UNVERIFIED';
      /** Why not verified: the signature does not match, or no UIDAI certificate is installed (an IT task). */
      unverifiedReason: 'BAD_SIGNATURE' | 'NO_CERTIFICATE' | null;
      data: AadhaarQrData;
      /** The QR's photo converted to JPEG (a data: URL for preview); only for a VERIFIED QR, else null. */
      photo: { mime: 'image/jpeg' | 'image/webp'; dataUrl: string } | null;
      /** The QR had a photo but it could not be converted (registration goes on; take a new photo). */
      photoFailed: boolean;
      /** Only when a mobile number was sent with the scan. */
      mobileMatch: MobileMatchResult | null;
    }
  | { ok: false; source: AadhaarScanSource; reason: AadhaarScanFailure };

/** Errors of the request itself (not of the QR), shown by the scanner and never passed to onResult. */
export type AadhaarScanRequestError = {
  ok: false;
  error: 'SIGNED_OUT' | 'FORBIDDEN' | 'BAD_REQUEST' | 'RATE_LIMITED' | 'UNEXPECTED';
  ref?: string;
};

export type AadhaarScanResponse = AadhaarScanResult | AadhaarScanRequestError;

export const AADHAAR_DECODE_URL = '/api/aadhaar/decode';
/** The zxing-wasm reader binary, served from our own origin for the camera fallback (no CDN). */
export const ZXING_WASM_URL = '/api/aadhaar/zxing-reader.wasm';
/** 9.5 MB: under the 10 MB request-body limit of Next's proxy, so a body is never cut short before we see it. */
export const AADHAAR_UPLOAD_MAX_BYTES = 9.5 * 1024 * 1024;
/** A QR holds at most 7,089 digits. */
export const AADHAAR_QR_TEXT_MAX = 8_000;
export const AADHAAR_MOBILE_FIELD_MAX = 20;
export const AADHAAR_UPLOAD_ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';
