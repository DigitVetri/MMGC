// Owner: T1. Locates the zxing-wasm reader binary inside node_modules (never fetched from a CDN).
import { readFileSync } from 'node:fs';
import { resolveDependency } from './resolve-dependency';

export const ZXING_READER_WASM = 'zxing-wasm/reader/zxing_reader.wasm';

let cached: Buffer | null = null;

/**
 * The zxing-wasm reader .wasm bytes, served to browsers (camera fallback when BarcodeDetector is missing) from the web
 * app's own origin, so no CDN is involved. The server-side reader loads it inside the decoder worker.
 */
export function zxingReaderWasm(): Buffer {
  cached ??= readFileSync(resolveDependency(ZXING_READER_WASM));
  return cached;
}
