// Owner: T1. Runs the untrusted-file decoders (sharp, pdf.js + @napi-rs/canvas, zxing-wasm, OpenJPEG) in a
// worker thread with its own heap limit, started and timed by ../decode-sandbox.ts. Plain JavaScript on purpose: it
// is started from a file path and never bundled. Libraries are imported from absolute paths the parent resolved
// (workerData.deps), so this file needs no node_modules next to it.
//
// Tasks (workerData.task):
//   findQr    { bytes, type: 'image' | 'pdf' }      → QR text | null
//   jp2ToJpeg { codestream, sycc, width, height }   → JPEG bytes (size already checked from the SIZ marker)
//   prepareForAi { bytes, mime, maxBytes, maxPx }   → { bytes, mime } small enough for the AI reader (minor 7)
//   selfTest  { mode: 'ok' | 'hang' | 'crash' | 'allocate' } → for the sandbox's own tests
// Failure codes posted back: UNREADABLE | PDF_PASSWORD | PHOTO | PIXEL_LIMIT (the parent maps them).
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { setInterval } from 'node:timers';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

class Fail extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const { task, deps } = workerData;
const load = (path) => import(pathToFileURL(path).href);
/** CommonJS modules imported from ESM expose their exports on `default` (and sometimes also as named exports). */
const api = (mod, key) => (key in mod ? mod : mod.default);

const FIRST_PASS_SIDE = 2400;
const PDF_SECOND_PASS_SIDE = 3600;
const MAX_INPUT_PIXELS = 60_000_000;

async function zxing() {
  const zx = api(await load(deps.zxing), 'readBarcodes');
  const wasm = readFileSync(deps.zxingWasm);
  await zx.prepareZXingModule({
    overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) },
    fireImmediately: true,
  });
  return zx;
}

/** The best QR text: an Aadhaar Secure QR (long number) first, then the old XML QR, then anything. */
async function scan(zx, img) {
  const found = await zx.readBarcodes(img, { formats: ['QRCode'], tryHarder: true, tryRotate: true, tryDownscale: true, maxNumberOfSymbols: 4 });
  const texts = found.filter((r) => r.isValid && r.text).map((r) => r.text);
  return texts.find((t) => /^\d{100,}$/.test(t.trim())) ?? texts.find((t) => t.includes('PrintLetterBarcodeData')) ?? texts[0] ?? null;
}

async function imagePasses(bytes) {
  const sharp = (await load(deps.sharp)).default;
  const zx = await zxing();
  const raw = async (p) => {
    const { data, info } = await p.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height, colorSpace: 'srgb' };
  };
  try {
    const base = () => sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS }).rotate(); // honour EXIF orientation
    const meta = await base().metadata();
    const side = Math.max(meta.width ?? 0, meta.height ?? 0);
    const fit = (p, s) => p.resize({ width: s, height: s, fit: 'inside', withoutEnlargement: true });
    const passes = [
      () => fit(base(), FIRST_PASS_SIDE),
      () => fit(base(), FIRST_PASS_SIDE).greyscale().normalise(),
      ...(side > 1400 ? [() => fit(base(), 1200).greyscale().normalise()] : []),
    ];
    for (const pass of passes) {
      const text = await scan(zx, await raw(pass()));
      if (text) return text;
    }
    return null;
  } catch {
    throw new Fail('UNREADABLE');
  }
}

async function pdfPasses(bytes) {
  // pdf.js runs its "worker" in-process here (this thread): load the worker module first.
  // Give pdf.js our canvas (by path), so it never has to find @napi-rs/canvas next to itself (absent in the
  // standalone build): the DOM polyfills it wants, and a CanvasFactory for its scratch canvases.
  const canvasLib = api(await load(deps.canvas), 'createCanvas');
  const { createCanvas } = canvasLib;
  globalThis.DOMMatrix ??= canvasLib.DOMMatrix;
  globalThis.Path2D ??= canvasLib.Path2D;
  globalThis.ImageData ??= canvasLib.ImageData;
  class CanvasFactory {
    create(width, height) {
      if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
      const canvas = createCanvas(width, height);
      return { canvas, context: canvas.getContext('2d') };
    }
    reset(cc, width, height) {
      cc.canvas.width = width;
      cc.canvas.height = height;
    }
    destroy(cc) {
      cc.canvas.width = cc.canvas.height = 0;
      cc.canvas = null;
      cc.context = null;
    }
    getNoAlphaContext(canvas) {
      return canvas.getContext('2d', { alpha: false });
    }
  }
  globalThis.pdfjsWorker = await load(deps.pdfjsWorker);
  const pdfjs = await load(deps.pdfjs);
  const zx = await zxing();
  const loading = pdfjs.getDocument({
    data: bytes, disableFontFace: true, useSystemFonts: false, maxImageSize: MAX_INPUT_PIXELS, verbosity: 0, CanvasFactory,
  });
  try {
    let page;
    let longest;
    try {
      const doc = await loading.promise;
      page = await doc.getPage(1);
      const unit = page.getViewport({ scale: 1 });
      longest = Math.max(unit.width, unit.height);
      if (!(longest > 0) || !Number.isFinite(longest)) throw new Fail('UNREADABLE'); // zero-size page
    } catch (e) {
      throw new Fail(e?.name === 'PasswordException' ? 'PDF_PASSWORD' : 'UNREADABLE');
    }
    for (const side of [FIRST_PASS_SIDE, PDF_SECOND_PASS_SIDE]) {
      let img;
      try {
        const viewport = page.getViewport({ scale: side / longest });
        const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
        img = { data: data.data, width: data.width, height: data.height, colorSpace: 'srgb' };
      } catch {
        throw new Fail('UNREADABLE');
      }
      const text = await scan(zx, img);
      if (text) return text;
    }
    return null;
  } finally {
    await loading.destroy().catch(() => {});
  }
}

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

/** Decoded samples → 8-bit interleaved pixels (1 or 3 channels); sYCC → RGB when the JP2 colour box asks for it. */
function toEightBit(decoded, info, sycc) {
  const { width, height, bitsPerSample, componentCount } = info;
  const count = width * height * componentCount;
  let samples;
  if (bitsPerSample <= 8) samples = decoded.subarray(0, count);
  else {
    const wide = new Uint16Array(decoded.buffer, decoded.byteOffset, count);
    samples = new Uint8Array(count);
    const shift = bitsPerSample - 8;
    for (let i = 0; i < count; i++) samples[i] = wide[i] >> shift;
  }
  if (componentCount === 1) return { pixels: Buffer.from(samples), channels: 1 };
  const out = Buffer.alloc(width * height * 3);
  for (let p = 0, s = 0; p < out.length; p += 3, s += componentCount) {
    const a = samples[s], b = samples[s + 1], c = samples[s + 2];
    if (sycc) {
      out[p] = clamp(a + 1.402 * (c - 128));
      out[p + 1] = clamp(a - 0.344136 * (b - 128) - 0.714136 * (c - 128));
      out[p + 2] = clamp(a + 1.772 * (b - 128));
    } else {
      out[p] = a;
      out[p + 1] = b;
      out[p + 2] = c;
    }
  }
  return { pixels: out, channels: 3 };
}

async function jp2ToJpeg({ codestream, sycc, width, height }) {
  const factory = (await load(deps.openjpeg)).default;
  const lib = await factory({ print() {}, printErr() {} }); // OpenJPEG logs header details to stdout otherwise
  const decoder = new lib.J2KDecoder();
  let info;
  let decoded;
  try {
    decoder.getEncodedBuffer(codestream.length).set(codestream);
    decoder.decode();
    info = decoder.getFrameInfo();
    decoded = decoder.getDecodedBuffer();
  } catch {
    throw new Fail('PHOTO');
  }
  if (info.width !== width || info.height !== height || ![1, 3, 4].includes(info.componentCount) || info.bitsPerSample > 16) {
    throw new Fail('PHOTO');
  }
  const { pixels, channels } = toEightBit(decoded, info, sycc && info.componentCount >= 3);
  const sharp = (await load(deps.sharp)).default;
  const jpeg = await sharp(pixels, { raw: { width, height, channels } }).jpeg({ quality: 88 }).toBuffer();
  return new Uint8Array(jpeg);
}

/**
 * Minor 7: an uploaded photo made small enough for the AI reader (at most maxPx on the long side and maxBytes), here in
 * the sandbox like every other decode of an untrusted file. PDFs go as they are. A file the image library cannot read
 * goes as it is when small enough (the AI may still read it).
 */
async function prepareForAi({ bytes, mime, maxBytes, maxPx }) {
  if (mime === 'application/pdf') return { bytes, mime };
  const sharp = (await load(deps.sharp)).default;
  const open = () => sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS });
  let meta = null;
  try {
    meta = await open().metadata();
  } catch (e) {
    if (e instanceof Error && /pixel limit/i.test(e.message)) throw new Fail('PIXEL_LIMIT');
  }
  if (!meta) {
    if (bytes.byteLength <= maxBytes) return { bytes, mime };
    throw new Fail('UNREADABLE');
  }
  const longSide = Math.max(meta.width ?? 0, meta.height ?? 0);
  if (bytes.byteLength <= maxBytes && longSide <= maxPx) return { bytes, mime };
  // Shrink step by step until both limits hold (phone photos usually fit at the first step).
  let side = Math.min(longSide || maxPx, maxPx);
  for (let i = 0; i < 6; i++) {
    const out = await open().rotate().resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    if (out.byteLength <= maxBytes) return { bytes: new Uint8Array(out), mime: 'image/jpeg' };
    side = Math.floor(side * 0.7);
  }
  throw new Fail('UNREADABLE');
}

async function selfTest({ mode }) {
  if (mode === 'hang') await new Promise(() => setInterval(() => {}, 1_000));
  if (mode === 'crash') process.exit(3);
  if (mode === 'allocate') {
    const keep = [];
    for (;;) keep.push(new Array(1_000_000).fill(Math.random()));
  }
  return 'ok';
}

async function main() {
  if (task.kind === 'findQr') return task.type === 'pdf' ? pdfPasses(task.bytes) : imagePasses(task.bytes);
  if (task.kind === 'jp2ToJpeg') return jp2ToJpeg(task);
  if (task.kind === 'selfTest') return selfTest(task);
  if (task.kind === 'prepareForAi') return prepareForAi(task);
  throw new Fail('UNREADABLE');
}

main().then(
  (value) => parentPort.postMessage({ ok: true, value }),
  (e) => parentPort.postMessage({ ok: false, code: e instanceof Fail ? e.code : 'UNREADABLE', name: e?.name ?? typeof e }),
);
