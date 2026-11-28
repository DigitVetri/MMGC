// Owner: T1. Locates the zxing-wasm reader binary inside node_modules (never fetched from a CDN).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

export const ZXING_READER_WASM = 'zxing-wasm/reader/zxing_reader.wasm';

let cached: Buffer | null = null;

/**
 * The zxing-wasm reader .wasm bytes. Used by the server-side QR reader and served to browsers (camera fallback when
 * BarcodeDetector is missing) from the web app's own origin, so no CDN is involved.
 */
export function zxingReaderWasm(): Buffer {
  if (cached) return cached;
  const bases = [import.meta.url, join(process.cwd(), 'package.json')];
  for (const base of bases) {
    try {
      cached = readFileSync(createRequire(base).resolve(ZXING_READER_WASM));
      return cached;
    } catch {
      // try the next base (bundled server code resolves from the app directory)
    }
  }
  throw new Error('The QR reader could not be loaded (zxing-wasm is not installed).');
}
