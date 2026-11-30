// Owner: T1. Runs the untrusted-file decoders (photos, PDFs, the QR's JPEG 2000 photo) in a worker thread:
//   - its own V8 heap, capped by resourceLimits (memoryMb), so a hostile file cannot exhaust the web process's heap;
//   - a hard timeout that terminates the worker;
//   - at most `maxActive` workers at once and `maxQueued` waiting; beyond that the request is refused as BUSY.
// A fresh worker per task: no decoder state (or poisoned module cache) survives a failure.
// Limits not covered by resourceLimits — wasm and native (sharp, canvas) memory — are bounded by the input caps in the
// worker (sharp limitInputPixels, pdf.js maxImageSize, canvas sides ≤ 3,600 px, photo SIZ ≤ 2,000 px).
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { QrUploadError } from './aadhaar-qr';
import { resolveDependency } from './resolve-dependency';
import { ZXING_READER_WASM } from './zxing-wasm-file';

export const DECODER_LIMITS = { memoryMb: 512, timeoutMs: 15_000, maxActive: 2, maxQueued: 4 } as const;

export type DecoderTask =
  | { kind: 'findQr'; bytes: Uint8Array; type: 'image' | 'pdf' }
  | { kind: 'jp2ToJpeg'; codestream: Uint8Array; sycc: boolean; width: number; height: number }
  | { kind: 'prepareForAi'; bytes: Uint8Array; mime: string; maxBytes: number; maxPx: number }
  | { kind: 'selfTest'; mode: 'ok' | 'hang' | 'crash' | 'allocate' };

/** Raised for a failed photo conversion (the caller treats the photo as missing). */
export class PhotoDecodeError extends Error {
  constructor() {
    super('The photo in the Aadhaar QR could not be read.');
    this.name = 'PhotoDecodeError';
  }
}

/** Raised when an image claims more pixels than the decoders accept (a decompression bomb is never decoded). */
export class PixelLimitError extends Error {
  constructor() {
    super('The image is larger than the pixel limit.');
    this.name = 'PixelLimitError';
  }
}

let deps: Record<string, string> | null = null;
function dependencies(): Record<string, string> {
  deps ??= {
    sharp: resolveDependency('sharp'),
    pdfjs: resolveDependency('pdfjs-dist/legacy/build/pdf.mjs'),
    pdfjsWorker: resolveDependency('pdfjs-dist/legacy/build/pdf.worker.mjs'),
    canvas: resolveDependency('@napi-rs/canvas'),
    zxing: resolveDependency('zxing-wasm/reader'),
    zxingWasm: resolveDependency(ZXING_READER_WASM),
    openjpeg: resolveDependency('@cornerstonejs/codec-openjpeg/decode'),
  };
  return deps;
}

/**
 * The worker script, by file path — never `new URL('./workers/…', import.meta.url)`, which the bundler would also publish
 * as a public file under /_next/static/media (minor 5). From source (dev, tests) it sits next to this module; in the
 * built server it is resolved through the package export, which next.config's outputFileTracingIncludes copies into
 * the standalone output.
 */
function workerFile(): string {
  const local = join(dirname(fileURLToPath(import.meta.url)), 'workers', 'decode-worker.mjs');
  return existsSync(local) ? local : resolveDependency('@mmgc/kyc/decode-worker');
}

let sharpPreloaded: Promise<unknown> | null = null;

/**
 * Never called. The worker loads @napi-rs/canvas by path; this literal import lets the build's file tracing copy the
 * package together with its platform binary (an optional dependency) into the standalone output.
 */
export const traceNativeDecoderLibraries = () => import('@napi-rs/canvas');

let active = 0;
const waiting: (() => void)[] = [];

async function slot(): Promise<void> {
  if (active < DECODER_LIMITS.maxActive) {
    active++;
    return;
  }
  if (waiting.length >= DECODER_LIMITS.maxQueued) throw new QrUploadError('BUSY');
  await new Promise<void>((resolve) => waiting.push(resolve));
}

function release(): void {
  const next = waiting.shift();
  if (next) next(); // hand the slot over
  else active--;
}

type Reply = { ok: true; value: unknown } | { ok: false; code: string; name?: string };

/** Runs one task in a fresh worker. Throws QrUploadError (BUSY / TIMEOUT / UNREADABLE / PDF_PASSWORD) or PhotoDecodeError. */
export async function runDecoder<T = unknown>(task: DecoderTask, opts: { timeoutMs?: number; memoryMb?: number } = {}): Promise<T> {
  await slot();
  try {
    // sharp's native library must be loaded in the main thread before any worker uses it.
    sharpPreloaded ??= import('sharp').catch(() => null);
    await sharpPreloaded;
    const reply = await new Promise<Reply | 'TIMEOUT' | 'CRASHED'>((resolve) => {
      const mb = opts.memoryMb ?? DECODER_LIMITS.memoryMb;
      const worker = new Worker(workerFile(), {
        workerData: { task, deps: dependencies() },
        resourceLimits: { maxOldGenerationSizeMb: mb, maxYoungGenerationSizeMb: Math.max(8, Math.min(64, mb / 8)) },
        stdout: true, // decoder libraries may print; never mix that into server logs
        stderr: true,
      });
      worker.stdout?.resume();
      worker.stderr?.resume();
      let settled = false;
      const done = (r: Reply | 'TIMEOUT' | 'CRASHED') => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void worker.terminate();
        resolve(r);
      };
      const timer = setTimeout(() => done('TIMEOUT'), opts.timeoutMs ?? DECODER_LIMITS.timeoutMs);
      worker.once('message', (m: Reply) => done(m));
      worker.once('error', () => done('CRASHED')); // incl. ERR_WORKER_OUT_OF_MEMORY
      worker.once('exit', () => done('CRASHED'));
    });
    if (reply === 'TIMEOUT') throw new QrUploadError('TIMEOUT');
    if (reply === 'CRASHED') throw new QrUploadError('UNREADABLE');
    if (reply.ok) return reply.value as T;
    if (reply.code === 'PHOTO') throw new PhotoDecodeError();
    if (reply.code === 'PDF_PASSWORD') throw new QrUploadError('PDF_PASSWORD');
    if (reply.code === 'PIXEL_LIMIT') throw new PixelLimitError();
    throw new QrUploadError('UNREADABLE');
  } finally {
    release();
  }
}
