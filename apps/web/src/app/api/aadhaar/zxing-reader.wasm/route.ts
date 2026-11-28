// Owner: T1. GET /api/aadhaar/zxing-reader.wasm — the zxing-wasm QR reader binary for the camera fallback (browsers
// without BarcodeDetector). Served from our own origin so no CDN is contacted. A public library file: no sign-in.
import { zxingReaderWasm } from '@mmgc/kyc';

export const dynamic = 'force-static';
export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  const wasm = zxingReaderWasm();
  return new Response(new Uint8Array(wasm), {
    headers: { 'Content-Type': 'application/wasm', 'Cache-Control': 'public, max-age=86400' },
  });
}
