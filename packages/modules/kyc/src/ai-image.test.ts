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
  it('passes PDFs through', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.4');
    expect((await prepareImageForAi(pdf, 'application/pdf')).bytes).toBe(pdf);
  });
});
