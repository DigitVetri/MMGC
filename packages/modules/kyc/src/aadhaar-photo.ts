// Owner: T1. JPEG 2000 photo from the Aadhaar Secure QR → JPEG, server-side (loaded lazily by convertAadhaarPhoto).
//
// Checked here, before anything is decoded: input size, the JP2 box structure, and the image size and component
// count from the codestream's SIZ marker (a decompression bomb is refused without decoding). The decoding itself —
// OpenJPEG (@cornerstonejs/codec-openjpeg pure-JS build) + sharp for the JPEG — runs in the sandboxed decoder worker.
import { PhotoDecodeError, runDecoder } from './decode-sandbox';

/** The photo inside a QR is ~1–2 KB; anything this large did not come from a QR. */
export const AADHAAR_PHOTO_MAX_BYTES = 64 * 1024;
const MAX_SIDE = 2_000;
const MAX_COMPONENTS = 4;

const photoError = () => new PhotoDecodeError();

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

/**
 * Image size from the J2K SIZ marker, which must directly follow SOC (FF4F): FF51, Lsiz, Rsiz, Xsiz, Ysiz, XOsiz,
 * YOsiz, XTsiz, YTsiz, XTOsiz, YTOsiz, Csiz. Width = Xsiz − XOsiz, height = Ysiz − YOsiz. Null when malformed.
 */
export function readJ2kSize(codestream: Uint8Array): { width: number; height: number; components: number } | null {
  if (codestream.length < 42 || codestream[0] !== 0xff || codestream[1] !== 0x4f || codestream[2] !== 0xff || codestream[3] !== 0x51) return null;
  const v = new DataView(codestream.buffer, codestream.byteOffset, codestream.byteLength);
  const lsiz = v.getUint16(4);
  if (lsiz < 41 || 4 + lsiz > codestream.length) return null;
  const width = v.getUint32(8) - v.getUint32(16);
  const height = v.getUint32(12) - v.getUint32(20);
  const components = v.getUint16(40);
  return width > 0 && height > 0 ? { width, height, components } : null;
}

export async function convertJp2ToJpeg(jp2: Uint8Array): Promise<{ mime: 'image/jpeg'; bytes: Uint8Array }> {
  if (!(jp2 instanceof Uint8Array) || jp2.length < 8 || jp2.length > AADHAAR_PHOTO_MAX_BYTES) throw photoError();
  const { codestream, sycc } = unwrap(jp2);
  const size = readJ2kSize(codestream);
  if (!size || size.width > MAX_SIDE || size.height > MAX_SIDE || size.components < 1 || size.components > MAX_COMPONENTS) {
    throw photoError();
  }
  try {
    const bytes = await runDecoder<Uint8Array>({ kind: 'jp2ToJpeg', codestream, sycc, width: size.width, height: size.height });
    return { mime: 'image/jpeg', bytes: new Uint8Array(bytes) };
  } catch (e) {
    if (e instanceof PhotoDecodeError) throw e;
    throw photoError(); // busy / timeout / crash: the photo is optional
  }
}
