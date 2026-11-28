import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { convertAadhaarPhoto, decodeSecureQr } from './aadhaar-qr';
import { AADHAAR_PHOTO_MAX_BYTES } from './aadhaar-photo';
import { buildSecureQr, syntheticJp2 } from './testing';

async function pixel(jpeg: Uint8Array, x: number, y: number) {
  const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return { rgb: [data[i]!, data[i + 1]!, data[i + 2]!], width: info.width, height: info.height };
}
const near = (a: number[], b: number[], tol = 12) => a.every((v, i) => Math.abs(v - b[i]!) <= tol);

describe('convertAadhaarPhoto (JPEG 2000 → JPEG)', () => {
  it('converts the photo carried in a Secure QR (raw J2K codestream)', async () => {
    const d = decodeSecureQr((await buildSecureQr()).qrText);
    const out = await convertAadhaarPhoto(d.photoJp2!);
    expect(out.mime).toBe('image/jpeg');
    expect(Buffer.from(out.bytes.subarray(0, 3))).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    const p = await pixel(out.bytes, 10, 10);
    expect(p.width).toBe(48);
    expect(p.height).toBe(60);
    expect(near(p.rgb, [50, 40, 128])).toBe(true); // the synthetic gradient: R = 5x, G = 4y, B = 128
  });

  it('converts a JP2 file (boxes around the codestream)', async () => {
    const out = await convertAadhaarPhoto(await syntheticJp2({ wrap: 'jp2', width: 64, height: 40 }));
    const p = await pixel(out.bytes, 20, 5);
    expect([p.width, p.height]).toEqual([64, 40]);
    expect(near(p.rgb, [100, 20, 128])).toBe(true);
  });

  it('applies the sYCC → RGB conversion a JP2 colour box asks for', async () => {
    const out = await convertAadhaarPhoto(await syntheticJp2({ wrap: 'jp2', sycc: true }));
    // encoded component values at (10,10) are Y=50, Cb=40, Cr=128 → RGB ≈ (50 + 1.402·0, 50 − 0.344·(−88), 50 + 1.772·(−88))
    const p = await pixel(out.bytes, 10, 10);
    expect(near(p.rgb, [50, 80, 0], 14)).toBe(true);
  });

  it('rejects data that is not JPEG 2000, and oversize input, with a plain error', async () => {
    await expect(convertAadhaarPhoto(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).rejects.toThrow(/photo/i);
    await expect(convertAadhaarPhoto(new Uint8Array([0xff, 0x4f, 0xff, 0x51, 0, 0, 0, 0]))).rejects.toThrow(/photo/i);
    await expect(convertAadhaarPhoto(new Uint8Array(AADHAAR_PHOTO_MAX_BYTES + 1))).rejects.toThrow(/photo/i);
  });
});
