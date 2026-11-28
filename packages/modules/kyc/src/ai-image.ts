// Owner: T3. Images are made small enough for the AI reader before they are sent (M-5): at most AI_IMAGE_MAX_PX on the
// long side and AI_IMAGE_MAX_BYTES. PDFs are sent as they are (they are already ≤ 10 MB uploads).
import sharp from 'sharp';
import type { DocumentMime } from './documents';

export const AI_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const AI_IMAGE_MAX_PX = 8000;
/** Uploads are untrusted: refuse to decode anything that claims more pixels than this (decompression bombs). */
export const AI_IMAGE_MAX_INPUT_PIXELS = 60_000_000;
const OPEN = { limitInputPixels: AI_IMAGE_MAX_INPUT_PIXELS } as const;

export async function prepareImageForAi(bytes: Uint8Array, mime: DocumentMime): Promise<{ bytes: Uint8Array; mime: DocumentMime }> {
  if (mime === 'application/pdf') return { bytes, mime };
  // A file the image library cannot read is sent as it is when small enough (the AI may still read it).
  const meta = await sharp(bytes, OPEN).metadata().catch((e: unknown) => {
    if (e instanceof Error && /pixel limit/i.test(e.message)) throw new Error('image exceeds the pixel limit for the AI reader');
    return null;
  });
  if (!meta) {
    if (bytes.byteLength <= AI_IMAGE_MAX_BYTES) return { bytes, mime };
    throw new Error('unreadable image too large for the AI reader');
  }
  const longSide = Math.max(meta.width ?? 0, meta.height ?? 0);
  if (bytes.byteLength <= AI_IMAGE_MAX_BYTES && longSide <= AI_IMAGE_MAX_PX) return { bytes, mime };
  // Shrink step by step until both limits hold (phone photos usually fit at the first step).
  let side = Math.min(longSide || AI_IMAGE_MAX_PX, AI_IMAGE_MAX_PX);
  for (let i = 0; i < 6; i++) {
    const out = await sharp(bytes, OPEN).rotate().resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 }).toBuffer();
    if (out.byteLength <= AI_IMAGE_MAX_BYTES) return { bytes: new Uint8Array(out), mime: 'image/jpeg' };
    side = Math.floor(side * 0.7);
  }
  throw new Error('image could not be reduced for the AI reader');
}
