import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { DOCUMENT_MAX_BYTES } from './documents';
import { QrUploadError, decodeQrFromUpload } from './aadhaar-qr';
import { buildSecureQr, pdfWithJpeg, qrPdf, qrPhotoJpeg, qrPng } from './testing';

const errorCode = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'no error';
  } catch (e) {
    expect(e).toBeInstanceOf(QrUploadError);
    return (e as QrUploadError).code;
  }
};

describe('decodeQrFromUpload', () => {
  it('reads a Secure QR from a PNG', async () => {
    const { qrText } = await buildSecureQr();
    expect(await decodeQrFromUpload(await qrPng(qrText), 'image/png')).toBe(qrText);
  });

  it('reads a Secure QR from a slightly rotated JPEG photo of a card', async () => {
    const { qrText } = await buildSecureQr();
    expect(await decodeQrFromUpload(await qrPhotoJpeg(qrText), 'image/jpeg')).toBe(qrText);
  });

  it('reads a WebP', async () => {
    const { qrText } = await buildSecureQr();
    const webp = await sharp(await qrPng(qrText)).webp({ lossless: true }).toBuffer();
    expect(await decodeQrFromUpload(new Uint8Array(webp), 'image/webp')).toBe(qrText);
  });

  it('reads the QR on the first page of a PDF', async () => {
    const { qrText } = await buildSecureQr();
    expect(await decodeQrFromUpload(await qrPdf(qrText), 'application/pdf')).toBe(qrText);
  });

  it('trusts the file content over the declared type', async () => {
    const { qrText } = await buildSecureQr();
    expect(await decodeQrFromUpload(await qrPng(qrText), 'image/jpeg')).toBe(qrText);
  });

  it('null when the image or page has no QR code', async () => {
    const blank = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#f0ede6' } }).png().toBuffer();
    expect(await decodeQrFromUpload(new Uint8Array(blank), 'image/png')).toBeNull();
    const jpeg = await sharp(blank).jpeg().toBuffer();
    expect(await decodeQrFromUpload(pdfWithJpeg(jpeg, 400, 300), 'application/pdf')).toBeNull();
  });

  it('rejects other file types, oversize files and unreadable files with a code', async () => {
    expect(await errorCode(decodeQrFromUpload(new TextEncoder().encode('just text'), 'text/plain'))).toBe('UNSUPPORTED_TYPE');
    expect(await errorCode(decodeQrFromUpload(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 2]), 'image/gif'))).toBe('UNSUPPORTED_TYPE');
    const big = new Uint8Array(DOCUMENT_MAX_BYTES + 1);
    big.set([0xff, 0xd8, 0xff]);
    expect(await errorCode(decodeQrFromUpload(big, 'image/jpeg'))).toBe('TOO_LARGE');
    expect(await errorCode(decodeQrFromUpload(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), 'image/jpeg'))).toBe('UNREADABLE');
    expect(await errorCode(decodeQrFromUpload(new TextEncoder().encode('%PDF-1.4\nnot really a pdf'), 'application/pdf'))).toBe('UNREADABLE');
  });

  it('a password-protected PDF is reported as such', async () => {
    expect(await errorCode(decodeQrFromUpload(ENCRYPTED_PDF, 'application/pdf'))).toBe('PDF_PASSWORD');
  });
});

/**
 * A tiny PDF with a standard-security /Encrypt dictionary whose /U entry matches no password (not even the empty one),
 * so a reader must ask for a password — like the e-Aadhaar PDF. Only the /Encrypt dictionary matters for this test.
 */
const ENCRYPTED_PDF = (() => {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
    '<< /Filter /Standard /V 1 /R 2 /O <' + 'a'.repeat(64) + '> /U <' + 'b'.repeat(64) + '> /P -44 >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `${xref}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Encrypt 4 0 R /ID [<0123456789abcdef0123456789abcdef> <0123456789abcdef0123456789abcdef>] >>\nstartxref\n${body.length}\n%%EOF\n`;
  return new TextEncoder().encode(body);
})();
