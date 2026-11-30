/** TEST ONLY — renders QR text as an image (PNG/JPEG) or a one-page PDF, for the upload decoder and E2E. */
import QRCode from 'qrcode';
import sharp from 'sharp';

export async function qrPng(text: string, opts: { scale?: number; margin?: number } = {}): Promise<Uint8Array> {
  const png = await QRCode.toBuffer(text, { errorCorrectionLevel: 'M', scale: opts.scale ?? 4, margin: opts.margin ?? 4 });
  return new Uint8Array(png);
}

/** A "photo" of the QR: placed on a larger grey card, rotated slightly and saved as JPEG. */
export async function qrPhotoJpeg(text: string): Promise<Uint8Array> {
  const png = await qrPng(text, { scale: 5 });
  const meta = await sharp(png).metadata();
  const pad = Math.round((meta.width ?? 800) * 0.4);
  const out = await sharp(png)
    .extend({ top: pad, bottom: pad, left: pad, right: pad, background: '#d9d4c7' })
    .rotate(4, { background: '#d9d4c7' })
    .jpeg({ quality: 85 })
    .toBuffer();
  return new Uint8Array(out);
}

/** A minimal one-page A4 PDF with the QR drawn as a JPEG image (DCTDecode) in the lower half of the page. */
export async function qrPdf(text: string): Promise<Uint8Array> {
  const png = await qrPng(text, { scale: 4 });
  const meta = await sharp(png).metadata();
  const jpeg = await sharp(png).flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer();
  return pdfWithJpeg(jpeg, meta.width ?? 0, meta.height ?? 0);
}

export function pdfWithJpeg(jpeg: Uint8Array, width: number, height: number): Uint8Array {
  const enc = (s: string) => Buffer.from(s, 'latin1');
  const content = 'q 260 0 0 260 300 120 cm /Im1 Do Q';
  const objs: Buffer[] = [
    enc('<< /Type /Catalog /Pages 2 0 R >>'),
    enc('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    enc('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>'),
    Buffer.concat([
      enc(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`),
      Buffer.from(jpeg),
      enc('\nendstream'),
    ]),
    enc(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`),
  ];
  const parts: Buffer[] = [enc('%PDF-1.4\n')];
  const offsets: number[] = [];
  let length = parts[0]!.length;
  objs.forEach((o, i) => {
    offsets.push(length);
    const b = Buffer.concat([enc(`${i + 1} 0 obj\n`), o, enc('\nendobj\n')]);
    parts.push(b);
    length += b.length;
  });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  parts.push(enc(`${xref}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return new Uint8Array(Buffer.concat(parts));
}
