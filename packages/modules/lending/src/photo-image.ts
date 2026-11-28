// Owner: 3a track B. Jewel photo checks without decoding or new dependencies: the pixel size from the file header
// (PNG IHDR, JPEG SOFn, WebP VP8 / VP8L / VP8X), and metadata stripping (EXIF incl. GPS, XMP, IPTC, comments, text chunks)
// before a photo is stored. A JPEG keeps only its EXIF orientation (rewritten as a minimal EXIF block) so it still shows
// upright; nothing else from the camera is kept.

/** Refuse photos larger than this (decompression-bomb guard; a phone photo is 12–50 MP, shrunk on the device first). */
export const PHOTO_MAX_PIXELS = 40_000_000;
export const PHOTO_MAX_SIDE = 12_000;

const u16be = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!;
const u32be = (b: Uint8Array, i: number) => ((b[i]! << 24) >>> 0) + ((b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!);
const u16le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);
const u24le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16);
const u32le = (b: Uint8Array, i: number) => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;
const fourcc = (b: Uint8Array, i: number) => String.fromCharCode(b[i]!, b[i + 1]!, b[i + 2]!, b[i + 3]!);
const startsWith = (b: Uint8Array, at: number, s: string) => b.length >= at + s.length && [...s].every((c, k) => b[at + k] === c.charCodeAt(0));

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isPng = (b: Uint8Array) => b.length >= 8 && PNG_SIG.every((v, i) => b[i] === v);
const isJpeg = (b: Uint8Array) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const isWebp = (b: Uint8Array) => b.length >= 12 && startsWith(b, 0, 'RIFF') && startsWith(b, 8, 'WEBP');

interface JpegSegment { marker: number; start: number; end: number }

/** JPEG segments up to (not including) SOS; `sos` = offset of the SOS marker (entropy data follows), or -1. */
function jpegSegments(b: Uint8Array): { segs: JpegSegment[]; sos: number } | null {
  const segs: JpegSegment[] = [];
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    let m = b[i + 1]!;
    while (m === 0xff && i + 2 < b.length) { i++; m = b[i + 1]!; }
    if (m === 0xda) return { segs, sos: i };
    if (m === 0xd9) return { segs, sos: -1 };
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { segs.push({ marker: m, start: i, end: i + 2 }); i += 2; continue; }
    const len = u16be(b, i + 2);
    if (len < 2 || i + 2 + len > b.length) return null;
    segs.push({ marker: m, start: i, end: i + 2 + len });
    i += 2 + len;
  }
  return null;
}

const isSof = (m: number) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

/** Width and height from the header; null when the header cannot be read as the declared type. */
export function imageSize(b: Uint8Array, mime: string): { width: number; height: number } | null {
  if (mime === 'image/png') {
    if (!isPng(b) || b.length < 24 || !startsWith(b, 12, 'IHDR')) return null;
    return { width: u32be(b, 16), height: u32be(b, 20) };
  }
  if (mime === 'image/jpeg') {
    if (!isJpeg(b)) return null;
    const parsed = jpegSegments(b);
    const sof = parsed?.segs.find((s) => isSof(s.marker) && s.end - s.start >= 9);
    return sof ? { width: u16be(b, sof.start + 7), height: u16be(b, sof.start + 5) } : null;
  }
  if (mime === 'image/webp') {
    if (!isWebp(b) || b.length < 25) return null;
    const kind = fourcc(b, 12);
    if (kind === 'VP8 ' && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
      return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
    }
    if (kind === 'VP8L' && b[20] === 0x2f) {
      const bits = u32le(b, 21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (kind === 'VP8X' && b.length >= 30) return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
    return null;
  }
  return null;
}

/** 'ok', 'too-large' (> PHOTO_MAX_PIXELS or a side > PHOTO_MAX_SIDE) or 'unreadable'. */
export function checkPhotoSize(b: Uint8Array, mime: string): 'ok' | 'too-large' | 'unreadable' {
  const s = imageSize(b, mime);
  if (!s || s.width < 1 || s.height < 1) return 'unreadable';
  if (s.width > PHOTO_MAX_SIDE || s.height > PHOTO_MAX_SIDE || s.width * s.height > PHOTO_MAX_PIXELS) return 'too-large';
  return 'ok';
}

/** EXIF orientation (1–8) from an APP1 "Exif" segment's payload, or null. */
function exifOrientation(b: Uint8Array, seg: JpegSegment): number | null {
  const p = seg.start + 4;
  if (!startsWith(b, p, 'Exif\0\0')) return null;
  const t = p + 6;
  if (t + 8 > seg.end) return null;
  const le = startsWith(b, t, 'II');
  if (!le && !startsWith(b, t, 'MM')) return null;
  const r16 = (i: number) => (le ? u16le(b, i) : u16be(b, i));
  const r32 = (i: number) => (le ? u32le(b, i) : u32be(b, i));
  const ifd = t + r32(t + 4);
  if (ifd + 2 > seg.end) return null;
  const n = r16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > seg.end) return null;
    if (r16(e) === 0x0112 && r16(e + 2) === 3) {
      const v = r16(e + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** A minimal APP1 EXIF segment holding only the orientation (big-endian TIFF, one IFD0 entry). */
function orientationApp1(o: number): number[] {
  const payload = [
    0x45, 0x78, 0x69, 0x66, 0, 0, // "Exif\0\0"
    0x4d, 0x4d, 0, 42, 0, 0, 0, 8, // "MM", 42, IFD0 at 8
    0, 1, // one entry
    0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, // Orientation, SHORT, 1, value
    0, 0, 0, 0, // no next IFD
  ];
  const len = payload.length + 2;
  return [0xff, 0xe1, (len >> 8) & 255, len & 255, ...payload];
}

function stripJpeg(b: Uint8Array): Uint8Array {
  const parsed = jpegSegments(b);
  if (!parsed || parsed.sos < 0) return b;
  let orientation: number | null = null;
  const keep: JpegSegment[] = [];
  for (const s of parsed.segs) {
    const m = s.marker;
    if (m === 0xe1) { orientation ??= exifOrientation(b, s); continue; } // EXIF (GPS, camera) / XMP
    if (m === 0xfe) continue; // comment
    if (m === 0xe2 && !startsWith(b, s.start + 4, 'ICC_PROFILE')) continue; // FlashPix etc.; the colour profile is kept
    if (m >= 0xe3 && m <= 0xef && m !== 0xee) continue; // other APPn incl. APP13 IPTC; APP14 (Adobe colour) kept
    keep.push(s);
  }
  const out: number[] = [0xff, 0xd8];
  const exif = orientation && orientation !== 1 ? orientationApp1(orientation) : [];
  let placed = exif.length === 0;
  for (const s of keep) {
    out.push(...b.subarray(s.start, s.end));
    if (!placed && s.marker === 0xe0) { out.push(...exif); placed = true; }
  }
  if (!placed) out.splice(2, 0, ...exif);
  const head = Uint8Array.from(out);
  const rest = b.subarray(parsed.sos);
  const all = new Uint8Array(head.length + rest.length);
  all.set(head);
  all.set(rest, head.length);
  return all;
}

const PNG_DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

function stripPng(b: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const len = u32be(b, i);
    const end = i + 12 + len;
    if (end > b.length) return b;
    if (!PNG_DROP.has(fourcc(b, i + 4))) parts.push(b.subarray(i, end));
    i = end;
  }
  return concat(parts);
}

function stripWebp(b: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  let i = 12;
  let vp8xAt = -1;
  let size = 4;
  while (i + 8 <= b.length) {
    const id = fourcc(b, i);
    const len = u32le(b, i + 4);
    const end = i + 8 + len + (len % 2);
    if (end > b.length) return b;
    if (id !== 'EXIF' && id !== 'XMP ') {
      if (id === 'VP8X') vp8xAt = 12 + size - 4;
      parts.push(b.subarray(i, end));
      size += end - i;
    }
    i = end;
  }
  const out = concat([Uint8Array.from([0x52, 0x49, 0x46, 0x46, size & 255, (size >> 8) & 255, (size >> 16) & 255, (size >>> 24) & 255, 0x57, 0x45, 0x42, 0x50]), ...parts]);
  if (vp8xAt >= 0) out[vp8xAt + 8] = out[vp8xAt + 8]! & ~(0x08 | 0x04);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** The photo without camera metadata (location, device, time, comments). Returns a copy; malformed input is returned as is. */
export function stripPhotoMetadata(b: Uint8Array, mime: string): Uint8Array {
  if (mime === 'image/jpeg' && isJpeg(b)) return stripJpeg(b);
  if (mime === 'image/png' && isPng(b)) return stripPng(b);
  if (mime === 'image/webp' && isWebp(b)) return stripWebp(b);
  return b;
}
