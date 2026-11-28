import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { AI_IMAGE_MAX_PX, prepareImageForAi } from './ai-image';

describe('prepareImageForAi (M-5)', () => {
  it('leaves a small image alone and shrinks an oversized one to the limits', async () => {
    const small = new Uint8Array(await sharp({ create: { width: 40, height: 20, channels: 3, background: '#ccc' } }).png().toBuffer());
    expect(await prepareImageForAi(small, 'image/png')).toEqual({ bytes: small, mime: 'image/png' });
    const wide = new Uint8Array(await sharp({ create: { width: 9000, height: 50, channels: 3, background: '#fff' } }).png().toBuffer());
    const out = await prepareImageForAi(wide, 'image/png');
    expect(out.mime).toBe('image/jpeg');
    const meta = await sharp(out.bytes).metadata();
    expect(meta.width).toBeLessThanOrEqual(AI_IMAGE_MAX_PX);
  });
  it('refuses an image whose declared size is over the pixel limit, without decoding it', async () => {
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
      const td = Buffer.concat([Buffer.from(type), data]);
      const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td));
      return Buffer.concat([len, td, c]);
    };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(20000, 0); ihdr.writeUInt32BE(20000, 4); ihdr[8] = 8; ihdr[9] = 0;
    const bomb = new Uint8Array(Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.alloc(100))), chunk('IEND', Buffer.alloc(0)),
    ]));
    await expect(prepareImageForAi(bomb, 'image/png')).rejects.toThrow(/pixel limit/);
  });
  it('passes PDFs through', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.4');
    expect((await prepareImageForAi(pdf, 'application/pdf')).bytes).toBe(pdf);
  });
});
