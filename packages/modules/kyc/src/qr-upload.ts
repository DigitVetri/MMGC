// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- ambient types must also reach apps that compile this package (web)
/// <reference path="./untyped-modules.d.ts" />
// Owner: T1. Finds and reads a QR code in an uploaded photo (JPEG/PNG/WebP) or the first page of a PDF. Server-side,
// loaded lazily by decodeQrFromUpload so importing @mmgc/kyc never loads sharp, pdf.js or the QR reader.
//
// Libraries: sharp (decode/resize photos), pdfjs-dist + @napi-rs/canvas (render PDF page 1 — no native build step,
// prebuilt binaries incl. Alpine/musl), zxing-wasm (ZXing-C++ QR reader, wasm bytes read from node_modules).
import { QrUploadError } from './aadhaar-qr';
import { DOCUMENT_MAX_BYTES } from './documents';
import { zxingReaderWasm } from './zxing-wasm-file';

type Kind = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';
/** zxing-wasm duck-types ImageData (RGBA). */
interface Rgba { data: Uint8ClampedArray; width: number; height: number; colorSpace: 'srgb' }

/** Longest side the reader looks at first; a second, larger pass is tried for PDFs. */
const FIRST_PASS_SIDE = 2_400;
const PDF_SECOND_PASS_SIDE = 3_600;
const MAX_INPUT_PIXELS = 60_000_000;

/** The file's real type from its first bytes (the declared type is not trusted). */
function sniff(b: Uint8Array): Kind | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') return 'image/webp';
  if (String.fromCharCode(...b.subarray(0, 1024)).includes('%PDF-')) return 'application/pdf';
  return null;
}

let reader: Promise<typeof import('zxing-wasm/reader')> | null = null;
function zxing() {
  reader ??= import('zxing-wasm/reader').then(async (m) => {
    const wasm = zxingReaderWasm();
    const wasmBinary = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer;
    await m.prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
    return m;
  });
  return reader;
}

/** The best QR text in the image: an Aadhaar Secure QR (long number) first, then the old XML QR, then anything. */
async function scan(img: Rgba): Promise<string | null> {
  const { readBarcodes } = await zxing();
  const found = await readBarcodes(img as ImageData, { formats: ['QRCode'], tryHarder: true, tryRotate: true, tryDownscale: true, maxNumberOfSymbols: 4 });
  const texts = found.filter((r) => r.isValid && r.text).map((r) => r.text);
  return texts.find((t) => /^\d{100,}$/.test(t.trim())) ?? texts.find((t) => t.includes('PrintLetterBarcodeData')) ?? texts[0] ?? null;
}

async function imagePasses(bytes: Uint8Array): Promise<string | null> {
  const { default: sharp } = await import('sharp');
  const raw = async (p: import('sharp').Sharp): Promise<Rgba> => {
    const { data, info } = await p.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height, colorSpace: 'srgb' };
  };
  try {
    const base = () => sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS }).rotate(); // honour EXIF orientation
    const meta = await base().metadata();
    const side = Math.max(meta.width ?? 0, meta.height ?? 0);
    const fit = (p: import('sharp').Sharp, s: number) => p.resize({ width: s, height: s, fit: 'inside', withoutEnlargement: true });
    const passes = [
      () => fit(base(), FIRST_PASS_SIDE),
      () => fit(base(), FIRST_PASS_SIDE).greyscale().normalise(),
      ...(side > 1_400 ? [() => fit(base(), 1_200).greyscale().normalise()] : []),
    ];
    for (const pass of passes) {
      const text = await scan(await raw(pass()));
      if (text) return text;
    }
    return null;
  } catch (e) {
    if (e instanceof QrUploadError) throw e;
    throw new QrUploadError('UNREADABLE');
  }
}

let pdfjsLoaded: Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')> | null = null;
function pdfjs() {
  pdfjsLoaded ??= (async () => {
    // Load the worker module in-process ("fake worker"): Node has no web workers, and this also works when bundled.
    const worker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    return import('pdfjs-dist/legacy/build/pdf.mjs');
  })();
  return pdfjsLoaded;
}

async function pdfPasses(bytes: Uint8Array): Promise<string | null> {
  const lib = await pdfjs();
  const { createCanvas } = await import('@napi-rs/canvas');
  const task = lib.getDocument({
    data: new Uint8Array(bytes), // pdf.js takes ownership of the buffer it is given
    disableFontFace: true,
    maxImageSize: MAX_INPUT_PIXELS,
    useSystemFonts: false,
    verbosity: 0,
  });
  try {
    let page;
    try {
      const doc = await task.promise;
      page = await doc.getPage(1);
    } catch (e) {
      throw new QrUploadError((e as { name?: string })?.name === 'PasswordException' ? 'PDF_PASSWORD' : 'UNREADABLE');
    }
    const unit = page.getViewport({ scale: 1 });
    const longest = Math.max(unit.width, unit.height);
    for (const side of [FIRST_PASS_SIDE, PDF_SECOND_PASS_SIDE]) {
      const viewport = page.getViewport({ scale: side / longest });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      try {
        await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport }).promise;
      } catch {
        throw new QrUploadError('UNREADABLE');
      }
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const text = await scan({ data: img.data, width: img.width, height: img.height, colorSpace: 'srgb' });
      if (text) return text;
    }
    return null;
  } finally {
    await task.destroy().catch(() => {});
  }
}

export async function findQrInUpload(bytes: Uint8Array, _declaredMime: string): Promise<string | null> {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new QrUploadError('UNREADABLE');
  if (bytes.length > DOCUMENT_MAX_BYTES) throw new QrUploadError('TOO_LARGE');
  const kind = sniff(bytes);
  if (!kind) throw new QrUploadError('UNSUPPORTED_TYPE');
  return kind === 'application/pdf' ? pdfPasses(bytes) : imagePasses(bytes);
}
