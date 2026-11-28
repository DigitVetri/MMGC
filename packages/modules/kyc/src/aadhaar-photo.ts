// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- ambient types must also reach apps that compile this package (web)
/// <reference path="./untyped-modules.d.ts" />
// Owner: T1. JPEG 2000 photo from the Aadhaar Secure QR → JPEG, server-side (loaded lazily by convertAadhaarPhoto).
//
// Decoder: @cornerstonejs/codec-openjpeg (OpenJPEG 2.5 compiled to JavaScript by the Cornerstone medical-imaging
// project, MIT/BSD). We use its pure-JS decode build, so no .wasm file has to be located at run time.
// Encoder for the output: sharp (already in the tree via Next).
import sharp from 'sharp';

/** The photo inside a QR is ~1–2 KB; anything this large did not come from a QR. */
export const AADHAAR_PHOTO_MAX_BYTES = 64 * 1024;
const MAX_SIDE = 2_000;

interface FrameInfo { width: number; height: number; bitsPerSample: number; componentCount: number; isSigned: boolean }
interface J2KDecoder {
  getEncodedBuffer(length: number): Uint8Array;
  decode(): void;
  getDecodedBuffer(): Uint8Array;
  getFrameInfo(): FrameInfo;
  delete?(): void;
}
type OpenJpeg = { J2KDecoder: new () => J2KDecoder };

let lib: Promise<OpenJpeg> | null = null;
function openJpeg(): Promise<OpenJpeg> {
  // print/printErr silenced: OpenJPEG logs header details to stdout by default.
  lib ??= import('@cornerstonejs/codec-openjpeg/decode').then((m) => (m.default as (opts: object) => Promise<OpenJpeg>)({
    print() {},
    printErr() {},
  }));
  return lib;
}

const photoError = () => new Error('The photo in the Aadhaar QR could not be read.');

interface Jp2Parts { codestream: Uint8Array; sycc: boolean }

/** A raw J2K codestream (FF 4F FF 51) or a JP2 file (box structure; codestream in the `jp2c` box, colour in jp2h/colr). */
function unwrap(bytes: Uint8Array): Jp2Parts {
  if (bytes[0] === 0xff && bytes[1] === 0x4f) return { codestream: bytes, sycc: false };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = (at: number) => String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
  if (bytes.length < 12 || type(4) !== 'jP  ') throw photoError();
  let sycc = false;
  const walk = (start: number, end: number): Uint8Array | null => {
    let at = start;
    while (at + 8 <= end) {
      let len = view.getUint32(at);
      const t = type(at + 4);
      let head = 8;
      if (len === 1) {
        if (at + 16 > end) break;
        len = Number(view.getBigUint64(at + 8));
        head = 16;
      } else if (len === 0) len = end - at;
      if (len < head || at + len > end) throw photoError();
      if (t === 'jp2c') return bytes.subarray(at + head, at + len);
      if (t === 'jp2h') walk(at + head, at + len);
      if (t === 'colr' && bytes[at + head] === 1 && len - head >= 7) sycc = view.getUint32(at + head + 3) === 18;
      at += len;
    }
    return null;
  };
  const codestream = walk(0, bytes.length);
  if (!codestream || codestream[0] !== 0xff || codestream[1] !== 0x4f) throw photoError();
  return { codestream, sycc };
}

const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

/** Decoded samples → 8-bit interleaved pixels (1 or 3 channels). */
function toEightBit(decoded: Uint8Array, info: FrameInfo, sycc: boolean): { pixels: Buffer; channels: 1 | 3 } {
  const { width, height, bitsPerSample, componentCount } = info;
  const count = width * height * componentCount;
  let samples: Uint8Array;
  if (bitsPerSample <= 8) samples = decoded.subarray(0, count);
  else {
    const wide = new Uint16Array(decoded.buffer, decoded.byteOffset, count);
    samples = new Uint8Array(count);
    const shift = bitsPerSample - 8;
    for (let i = 0; i < count; i++) samples[i] = wide[i]! >> shift;
  }
  if (componentCount === 1) return { pixels: Buffer.from(samples), channels: 1 };
  const out = Buffer.alloc(width * height * 3);
  for (let p = 0, s = 0; p < out.length; p += 3, s += componentCount) {
    const a = samples[s]!, b = samples[s + 1]!, c = samples[s + 2]!;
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

export async function convertJp2ToJpeg(jp2: Uint8Array): Promise<{ mime: 'image/jpeg'; bytes: Uint8Array }> {
  if (!(jp2 instanceof Uint8Array) || jp2.length < 8 || jp2.length > AADHAAR_PHOTO_MAX_BYTES) throw photoError();
  const { codestream, sycc } = unwrap(jp2);
  const { J2KDecoder } = await openJpeg();
  const decoder = new J2KDecoder();
  try {
    let info: FrameInfo;
    let decoded: Uint8Array;
    try {
      decoder.getEncodedBuffer(codestream.length).set(codestream);
      decoder.decode();
      info = decoder.getFrameInfo();
      decoded = decoder.getDecodedBuffer();
    } catch {
      throw photoError();
    }
    const { width, height, componentCount, bitsPerSample } = info;
    if (!width || !height || width > MAX_SIDE || height > MAX_SIDE || ![1, 3, 4].includes(componentCount) || bitsPerSample > 16) {
      throw photoError();
    }
    const { pixels, channels } = toEightBit(decoded, info, sycc && componentCount >= 3);
    const bytes = await sharp(pixels, { raw: { width, height, channels } }).jpeg({ quality: 88 }).toBuffer();
    return { mime: 'image/jpeg', bytes: new Uint8Array(bytes) };
  } finally {
    decoder.delete?.();
  }
}
