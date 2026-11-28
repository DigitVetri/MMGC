// Test-only: the text of a PDF, page by page, through pdf.js (via unpdf) — the text a reader would copy out of it.
import { getDocumentProxy } from 'unpdf';

export interface PdfText {
  pages: string[];
  /** All pages joined, whitespace collapsed — for `toContain` checks. */
  flat: string;
  info: Record<string, unknown>;
  /** BaseFont names embedded in the file (e.g. 'ABCDEF+NotoSansTamil-Regular'). */
  fonts: string[];
}

export async function pdfText(bytes: Uint8Array): Promise<PdfText> {
  const doc = await getDocumentProxy(new Uint8Array(bytes), { useSystemFonts: false, disableFontFace: true, verbosity: 0 });
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    let text = '';
    for (const item of content.items) {
      if (!('str' in item)) continue;
      text += item.str + (item.hasEOL ? '\n' : '');
    }
    pages.push(text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n'));
  }
  const meta = await doc.getMetadata();
  await doc.cleanup();
  const fonts = [...new Set([...Buffer.from(bytes).toString('latin1').matchAll(/\/BaseFont \/([A-Za-z0-9+_-]+)/g)].map((m) => m[1]!))];
  return { pages, flat: pages.join('\n').replace(/\s+/g, ' '), info: meta.info as Record<string, unknown>, fonts };
}
