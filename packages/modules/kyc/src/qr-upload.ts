// Owner: T1. Finds and reads a QR code in an uploaded photo (JPEG/PNG/WebP) or the first page of a PDF. Server-side,
// loaded lazily by decodeQrFromUpload. The file is checked here (size, real type from its first bytes); the decoding
// itself — sharp, pdf.js + @napi-rs/canvas, zxing-wasm — runs in the sandboxed decoder worker (decode-sandbox.ts,
// workers/decode-worker.mjs) with a memory limit, a timeout and a concurrency cap.
import { QrUploadError } from './aadhaar-qr';
import { runDecoder } from './decode-sandbox';
import { DOCUMENT_MAX_BYTES } from './documents';

type Kind = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

/** The file's real type from its first bytes (the declared type is not trusted). */
function sniff(b: Uint8Array): Kind | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') return 'image/webp';
  if (String.fromCharCode(...b.subarray(0, 1024)).includes('%PDF-')) return 'application/pdf';
  return null;
}

export async function findQrInUpload(bytes: Uint8Array, _declaredMime: string): Promise<string | null> {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new QrUploadError('UNREADABLE');
  if (bytes.length > DOCUMENT_MAX_BYTES) throw new QrUploadError('TOO_LARGE');
  const kind = sniff(bytes);
  if (!kind) throw new QrUploadError('UNSUPPORTED_TYPE');
  return runDecoder<string | null>({ kind: 'findQr', bytes, type: kind === 'application/pdf' ? 'pdf' : 'image' });
}
