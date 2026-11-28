import { describe, expect, it } from 'vitest';
import { PHOTO_MAX_PIXELS, PHOTO_MAX_SIDE, checkPhotoSize, imageSize, stripPhotoMetadata } from './photo-image';

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const be16 = (n: number) => [(n >>> 8) & 255, n & 255];
const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const le24 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
const has = (b: Uint8Array, s: string) => Buffer.from(b).includes(Buffer.from(s, 'latin1'));

const pngChunk = (type: string, data: number[]) => [...be32(data.length), ...ascii(type), ...data, 0, 0, 0, 0];
function png(w: number, h: number, extra: number[][] = []) {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...pngChunk('IHDR', [...be32(w), ...be32(h), 8, 6, 0, 0, 0]),
    ...extra.flat(),
    ...pngChunk('IDAT', [1, 2, 3]),
    ...pngChunk('IEND', []),
  ]);
}

const seg = (marker: number, data: number[]) => [0xff, marker, ...be16(data.length + 2), ...data];
/** APP1 Exif, big-endian TIFF, IFD0 = Orientation + a GPS pointer, followed by a fake GPS block. */
function exifApp1(orientation: number) {
  const tiff = [...ascii('MM'), 0, 42, ...be32(8), ...be16(2),
    ...be16(0x0112), ...be16(3), ...be32(1), ...be16(orientation), 0, 0,
    ...be16(0x8825), ...be16(4), ...be32(1), ...be32(38),
    ...be32(0), ...ascii('GPSDATA-11.0168N-76.9558E')];
  return seg(0xe1, [...ascii('Exif'), 0, 0, ...tiff]);
}
function jpeg(w: number, h: number, orientation: number | null = 6) {
  return new Uint8Array([
    0xff, 0xd8,
    ...seg(0xe0, [...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...(orientation === null ? [] : exifApp1(orientation)),
    ...seg(0xed, ascii('Photoshop 3.0 IPTC-CAPTION')),
    ...seg(0xfe, ascii('COMMENT-PHONE-MODEL')),
    ...seg(0xdb, new Array(65).fill(1)),
    ...seg(0xc0, [8, ...be16(h), ...be16(w), 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]),
    ...seg(0xda, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0]),
    0x12, 0x34, 0xff, 0x00, 0x56,
    0xff, 0xd9,
  ]);
}

const riffChunk = (fourcc: string, data: number[]) => [...ascii(fourcc), ...le32(data.length), ...data, ...(data.length % 2 ? [0] : [])];
function webp(chunks: number[][]) {
  const body = [...ascii('WEBP'), ...chunks.flat()];
  return new Uint8Array([...ascii('RIFF'), ...le32(body.length), ...body]);
}
const vp8 = (w: number, h: number) => riffChunk('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, w & 255, (w >> 8) & 0x3f, h & 255, (h >> 8) & 0x3f]);
const vp8l = (w: number, h: number) => {
  const bits = (w - 1) | ((h - 1) << 14);
  return riffChunk('VP8L', [0x2f, ...le32(bits >>> 0)]);
};
const vp8x = (flags: number, w: number, h: number) => riffChunk('VP8X', [flags, 0, 0, 0, ...le24(w - 1), ...le24(h - 1)]);

describe('imageSize (from the file header, no decoding)', () => {
  it('reads PNG, JPEG and every WebP flavour', () => {
    expect(imageSize(png(640, 480), 'image/png')).toEqual({ width: 640, height: 480 });
    expect(imageSize(jpeg(4000, 3000), 'image/jpeg')).toEqual({ width: 4000, height: 3000 });
    expect(imageSize(webp([vp8(320, 200)]), 'image/webp')).toEqual({ width: 320, height: 200 });
    expect(imageSize(webp([vp8l(1000, 16383)]), 'image/webp')).toEqual({ width: 1000, height: 16383 });
    expect(imageSize(webp([vp8x(0x08, 5000, 7000), vp8(10, 10)]), 'image/webp')).toEqual({ width: 5000, height: 7000 });
  });
  it('is null for a header it cannot read', () => {
    expect(imageSize(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'image/png')).toBeNull();
    expect(imageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 2]), 'image/jpeg')).toBeNull();
    expect(imageSize(webp([riffChunk('ALPH', [1])]), 'image/webp')).toBeNull();
    expect(imageSize(png(10, 10), 'image/jpeg')).toBeNull();
  });
});

describe('checkPhotoSize', () => {
  it(`refuses more than ${PHOTO_MAX_PIXELS / 1e6} MP or ${PHOTO_MAX_SIDE} px a side`, () => {
    expect(checkPhotoSize(png(8000, 5000), 'image/png')).toBe('ok'); // exactly 40 MP
    expect(checkPhotoSize(png(8000, 5001), 'image/png')).toBe('too-large');
    expect(checkPhotoSize(png(12001, 10), 'image/png')).toBe('too-large');
    expect(checkPhotoSize(png(12000, 10), 'image/png')).toBe('ok');
    expect(checkPhotoSize(png(0, 10), 'image/png')).toBe('unreadable');
    expect(checkPhotoSize(new Uint8Array([1, 2, 3]), 'image/png')).toBe('unreadable');
  });
});

describe('stripPhotoMetadata', () => {
  it('JPEG: drops EXIF (GPS), IPTC and comments, keeps only the orientation so the photo still shows upright', () => {
    const out = stripPhotoMetadata(jpeg(400, 300, 6), 'image/jpeg');
    expect(has(out, 'GPSDATA')).toBe(false);
    expect(has(out, 'IPTC')).toBe(false);
    expect(has(out, 'COMMENT')).toBe(false);
    expect(has(out, 'JFIF')).toBe(true);
    expect(imageSize(out, 'image/jpeg')).toEqual({ width: 400, height: 300 });
    // Re-parsed orientation survives; the image data after SOS is unchanged.
    expect(has(out, 'Exif')).toBe(true);
    expect([...out.slice(-7)]).toEqual([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9]);
    const again = stripPhotoMetadata(out, 'image/jpeg');
    expect([...again]).toEqual([...out]);
  });
  it('JPEG with orientation 1 or no EXIF keeps no EXIF at all', () => {
    expect(has(stripPhotoMetadata(jpeg(10, 10, 1), 'image/jpeg'), 'Exif')).toBe(false);
    expect(has(stripPhotoMetadata(jpeg(10, 10, null), 'image/jpeg'), 'Exif')).toBe(false);
  });
  it('PNG: drops text, EXIF and time chunks', () => {
    const src = png(10, 10, [pngChunk('tEXt', ascii('Comment\0secret')), pngChunk('eXIf', ascii('MM\0*GPS')), pngChunk('iTXt', ascii('x')), pngChunk('tIME', [7, 234, 11, 28, 1, 2, 3])]);
    const out = stripPhotoMetadata(src, 'image/png');
    for (const t of ['tEXt', 'eXIf', 'iTXt', 'tIME', 'secret']) expect(has(out, t)).toBe(false);
    for (const t of ['IHDR', 'IDAT', 'IEND']) expect(has(out, t)).toBe(true);
  });
  it('WebP: drops EXIF and XMP chunks, clears their flags and fixes the RIFF size', () => {
    const out = stripPhotoMetadata(webp([vp8x(0x08 | 0x04 | 0x10, 10, 10), riffChunk('EXIF', ascii('GPSDATA')), riffChunk('XMP ', ascii('<x/>')), vp8(10, 10)]), 'image/webp');
    expect(has(out, 'GPSDATA')).toBe(false);
    expect(has(out, 'XMP ')).toBe(false);
    expect(out[20]).toBe(0x10); // VP8X flags: alpha kept, EXIF/XMP cleared
    expect(Buffer.from(out).readUInt32LE(4)).toBe(out.length - 8);
    expect(imageSize(out, 'image/webp')).toEqual({ width: 10, height: 10 });
  });
});
