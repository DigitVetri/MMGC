// Owner: T3. Images are made small enough for the AI reader before they are sent (M-5): at most AI_IMAGE_MAX_PX on the
// long side and AI_IMAGE_MAX_BYTES. PDFs are sent as they are (they are already ≤ 10 MB uploads).
// Minor 7: the decoding itself runs in the decode sandbox (worker thread with its own heap cap, a timeout and a
// concurrency limit), like every other decoder of an untrusted upload; it is also pixel-capped (decompression bombs).
import { runDecoder } from './decode-sandbox';
import type { DocumentMime } from './documents';

export const AI_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const AI_IMAGE_MAX_PX = 8000;
/** Uploads are untrusted: the worker refuses to decode anything that claims more pixels than this. */
export const AI_IMAGE_MAX_INPUT_PIXELS = 60_000_000;

export async function prepareImageForAi(bytes: Uint8Array, mime: DocumentMime): Promise<{ bytes: Uint8Array; mime: DocumentMime }> {
  if (mime === 'application/pdf') return { bytes, mime };
  const out = await runDecoder<{ bytes: Uint8Array; mime: DocumentMime }>(
    { kind: 'prepareForAi', bytes, mime, maxBytes: AI_IMAGE_MAX_BYTES, maxPx: AI_IMAGE_MAX_PX },
    { timeoutMs: 30_000 },
  );
  return { bytes: new Uint8Array(out.bytes), mime: out.mime };
}
