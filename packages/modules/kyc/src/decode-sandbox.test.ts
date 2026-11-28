import { describe, expect, it } from 'vitest';
import { QrUploadError, convertAadhaarPhoto, decodeQrFromUpload } from './aadhaar-qr';
import { DECODER_LIMITS, runDecoder } from './decode-sandbox';
import { readJ2kSize } from './aadhaar-photo';
import { buildSecureQr, qrPng, syntheticJp2 } from './testing';

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return e instanceof QrUploadError ? e.code : `other: ${(e as Error).message}`;
  }
};

/** A J2K codestream whose SIZ marker claims the given size / components (no real image data follows). */
function sizBomb(width: number, height: number, components: number): Uint8Array {
  const siz = Buffer.alloc(2 + 2 + 36 + 2 + components * 3);
  siz.writeUInt16BE(0xff51, 0);
  siz.writeUInt16BE(38 + components * 3, 2); // Lsiz
  siz.writeUInt32BE(width, 6); // Xsiz
  siz.writeUInt32BE(height, 10); // Ysiz
  siz.writeUInt32BE(width, 22); // XTsiz
  siz.writeUInt32BE(height, 26); // YTsiz
  siz.writeUInt16BE(components, 38); // Csiz
  return new Uint8Array(Buffer.concat([Buffer.from([0xff, 0x4f]), siz, Buffer.alloc(64)]));
}

describe('JPEG 2000 size check before decoding (SIZ marker)', () => {
  it('reads width, height and components from a real codestream', async () => {
    expect(readJ2kSize(await syntheticJp2({ width: 48, height: 60 }))).toEqual({ width: 48, height: 60, components: 3 });
  });

  it('a decompression bomb (huge SIZ) or > 4 components is refused without decoding', async () => {
    const t0 = Date.now();
    await expect(convertAadhaarPhoto(sizBomb(60_000, 60_000, 3))).rejects.toThrow(/photo/i);
    await expect(convertAadhaarPhoto(sizBomb(2_001, 100, 3))).rejects.toThrow(/photo/i);
    await expect(convertAadhaarPhoto(sizBomb(100, 100, 5))).rejects.toThrow(/photo/i);
    await expect(convertAadhaarPhoto(new Uint8Array([0xff, 0x4f, 0xff, 0x52, 0, 4, 0, 0]))).rejects.toThrow(/photo/i); // no SIZ
    expect(Date.now() - t0).toBeLessThan(1_000);
  });
});

describe('decoder sandbox (worker thread, memory limit, timeout, concurrency cap)', () => {
  it('limits are as documented', () => {
    expect(DECODER_LIMITS).toMatchObject({ memoryMb: 512, timeoutMs: 15_000, maxActive: 2, maxQueued: 4 });
  });

  it('a decoder that hangs is terminated at the timeout', async () => {
    const t0 = Date.now();
    expect(await code(runDecoder({ kind: 'selfTest', mode: 'hang' }, { timeoutMs: 300 }))).toBe('TIMEOUT');
    expect(Date.now() - t0).toBeLessThan(3_000);
  });

  it('a worker that crashes or runs out of memory fails that request only; the next one works', async () => {
    expect(await code(runDecoder({ kind: 'selfTest', mode: 'crash' }))).toBe('UNREADABLE');
    expect(await code(runDecoder({ kind: 'selfTest', mode: 'allocate' }, { memoryMb: 32 }))).toBe('UNREADABLE');
    const { qrText } = await buildSecureQr();
    expect(await decodeQrFromUpload(await qrPng(qrText), 'image/png')).toBe(qrText);
  });

  it('when 2 are running and 4 are waiting, the next request is refused as BUSY at once', async () => {
    const hang = () => runDecoder({ kind: 'selfTest', mode: 'hang' }, { timeoutMs: 400 });
    const running = Array.from({ length: 6 }, hang);
    expect(await code(hang())).toBe('BUSY');
    expect(await Promise.all(running.map(code))).toEqual(Array(6).fill('TIMEOUT'));
    expect(await code(runDecoder({ kind: 'selfTest', mode: 'ok' }))).toBe('no error'); // slots are released
  });
});
