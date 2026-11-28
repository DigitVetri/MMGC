// Owner: 3a track E. pdfkit page furniture shared by the three documents: branded header, footer with page numbers,
// DRAFT watermark, Tamil-safe text runs, key/value grids, tables with photo thumbnails and signature lines.
//
// Library choice: pdfkit (MIT, maintained, pure JS — no headless browser) with fontkit's OpenType shaping, which
// handles Tamil (GSUB/GPOS, Indic reordering). One embedded font family covers every script we print: Noto Sans
// Tamil (OFL) also carries Noto Sans Latin, digits and the rupee sign. Fonts are subset on embed.
import PDFDocument from 'pdfkit';
import { MMGC_LOGO_PNG_B64, NOTO_SANS_TAMIL_BOLD_B64, NOTO_SANS_TAMIL_REGULAR_B64 } from './assets.generated';
import { NONE } from './format';
import type { RenderOptions } from './types';

export type Doc = PDFKit.PDFDocument;

let fonts: { regular: Buffer; bold: Buffer } | null = null;
function loadFonts() {
  fonts ??= { regular: Buffer.from(NOTO_SANS_TAMIL_REGULAR_B64, 'base64'), bold: Buffer.from(NOTO_SANS_TAMIL_BOLD_B64, 'base64') };
  return fonts;
}

let logo: Uint8Array | null = null;
/** The MMGC logo (PNG) bundled with this package — the default Branding.logoPng. */
export function mmgcLogoPng(): Uint8Array {
  logo ??= new Uint8Array(Buffer.from(MMGC_LOGO_PNG_B64, 'base64'));
  return logo;
}

export const COLORS = {
  ink: '#1B2430', muted: '#5B6573', navy: '#1E3A5F', gold: '#B8892B', line: '#D9D4C7', sunken: '#F2EFE6', draft: '#B3261E',
} as const;

export interface DocMeta {
  /** PDF title and the big heading on page 1. */
  title: string;
  subtitle?: string;
  /** Left side of every footer (document kind + reference). */
  footer: string;
  /** Fixed metadata date so a re-render of the same data gives the same document. */
  createdAt: Date;
  /** Small line printed above the footer on every page (e.g. the placeholder-wording notice). */
  note?: string;
}

const MARGIN = { top: 40, bottom: 56, left: 48, right: 48 } as const;

export function startDoc(opts: RenderOptions, meta: DocMeta): Doc {
  const f = loadFonts();
  const doc = new PDFDocument({
    size: 'A4',
    margins: { ...MARGIN },
    bufferPages: true,
    // pdfkit accepts font bytes here (types say string); avoids loading its built-in Helvetica.
    font: f.regular as unknown as string,
    pdfVersion: '1.7',
    lang: opts.language === 'ta' ? 'ta-IN' : 'en-IN',
    displayTitle: true,
    info: {
      Title: meta.title, Author: opts.branding.companyLegalName, Subject: meta.footer, Creator: 'MMGC-360', Producer: 'MMGC-360',
      CreationDate: meta.createdAt, ModDate: meta.createdAt,
    },
  });
  doc.registerFont('body', f.regular);
  doc.registerFont('bold', f.bold);
  doc.font('body').fontSize(10).fillColor(COLORS.ink);
  header(doc, opts, meta);
  return doc;
}

const contentWidth = (doc: Doc) => doc.page.width - doc.page.margins.left - doc.page.margins.right;
const bottom = (doc: Doc) => doc.page.height - doc.page.margins.bottom;

/** Starts a new page when fewer than `needed` points are left. */
export function ensureSpace(doc: Doc, needed: number): void {
  if (doc.y + needed > bottom(doc)) {
    doc.addPage();
    doc.y = doc.page.margins.top;
  }
}

/** Splits text into Tamil and non-Tamil runs: fontkit picks one script per run, so each run is shaped correctly. */
export function scriptRuns(text: string): string[] {
  return text.match(/[஀-௿‌‍]+|[^஀-௿‌‍]+/g) ?? [''];
}

export interface WriteOptions extends PDFKit.Mixins.TextOptions {
  bold?: boolean;
  size?: number;
  color?: string;
}

/** Writes text (any mix of Tamil and Latin) at the cursor, or at x/y when given. */
export function write(doc: Doc, text: string, o: WriteOptions = {}, x?: number, y?: number): void {
  const { bold, size, color, ...textOpts } = o;
  doc.font(bold ? 'bold' : 'body').fontSize(size ?? 10).fillColor(color ?? COLORS.ink);
  const runs = scriptRuns(text);
  runs.forEach((run, i) => {
    const opts = { ...textOpts, continued: i < runs.length - 1 ? true : (textOpts.continued ?? false) };
    if (i === 0 && x !== undefined) doc.text(run, x, y, opts);
    else doc.text(run, opts);
  });
}

function header(doc: Doc, opts: RenderOptions, meta: DocMeta): void {
  const { branding } = opts;
  const left = doc.page.margins.left;
  const top = doc.page.margins.top;
  const width = contentWidth(doc);
  if (branding.logoPng) doc.image(Buffer.from(branding.logoPng), left, top, { fit: [150, 50] });
  else write(doc, branding.companyName, { bold: true, size: 16, color: COLORS.navy }, left, top + 10);
  const infoX = left + 170;
  const infoW = width - 170;
  write(doc, branding.companyLegalName, { bold: true, size: 11, align: 'right', width: infoW }, infoX, top + 2);
  if (branding.companyAddress) write(doc, branding.companyAddress, { size: 8.5, color: COLORS.muted, align: 'right', width: infoW });
  if (branding.companyPhone) write(doc, `Phone ${branding.companyPhone}`, { size: 8.5, color: COLORS.muted, align: 'right', width: infoW });
  const ruleY = Math.max(top + 56, doc.y + 6);
  doc.moveTo(left, ruleY).lineTo(left + width, ruleY).lineWidth(1.5).strokeColor(COLORS.gold).stroke();
  doc.y = ruleY + 12;
  write(doc, meta.title, { bold: true, size: 17, color: COLORS.navy }, left, doc.y);
  if (meta.subtitle) write(doc, meta.subtitle, { size: 9, color: COLORS.muted });
  doc.moveDown(0.8);
}

/** Section heading with a thin rule. */
export function heading(doc: Doc, text: string): void {
  ensureSpace(doc, 48);
  doc.moveDown(0.4);
  const left = doc.page.margins.left;
  write(doc, text, { bold: true, size: 12, color: COLORS.navy }, left, doc.y);
  const y = doc.y + 2;
  doc.moveTo(left, y).lineTo(left + contentWidth(doc), y).lineWidth(0.5).strokeColor(COLORS.line).stroke();
  doc.y = y + 6;
}

/** `keepWith`: points that must follow on the same page (e.g. SIGNATURE_BLOCK_HEIGHT for the last paragraph). */
export function paragraph(doc: Doc, text: string, o: WriteOptions = {}, keepWith = 0): void {
  doc.font(o.bold ? 'bold' : 'body').fontSize(o.size ?? 10);
  const h = keepWith > 0 ? doc.heightOfString(text, { width: contentWidth(doc), lineGap: 2 }) + 6 : 0;
  ensureSpace(doc, Math.max(24, h + keepWith));
  write(doc, text, { lineGap: 2, paragraphGap: 6, width: contentWidth(doc), ...o }, doc.page.margins.left, doc.y);
}

export function bullets(doc: Doc, lines: string[]): void {
  const left = doc.page.margins.left;
  for (const line of lines) {
    ensureSpace(doc, 24);
    const y = doc.y;
    write(doc, '•', { color: COLORS.gold }, left + 4, y);
    write(doc, line, { lineGap: 2, width: contentWidth(doc) - 18 }, left + 18, y);
    doc.moveDown(0.25);
  }
  doc.moveDown(0.3);
}

/** A grid of label / value pairs (`columns` per row). */
export function fields(doc: Doc, items: [string, string][], columns = 2): void {
  const left = doc.page.margins.left;
  const colW = contentWidth(doc) / columns;
  for (let i = 0; i < items.length; i += columns) {
    const row = items.slice(i, i + columns);
    doc.font('body');
    const h = Math.max(...row.map(([, v]) => doc.fontSize(10).heightOfString(v || NONE, { width: colW - 12 }))) + 16;
    ensureSpace(doc, h);
    const y = doc.y;
    row.forEach(([label, value], c) => {
      write(doc, label, { size: 7.5, color: COLORS.muted, width: colW - 12 }, left + c * colW, y);
      write(doc, value || NONE, { size: 10, width: colW - 12 }, left + c * colW, y + 10);
    });
    doc.y = y + h;
  }
  doc.moveDown(0.3);
}

export interface Column {
  header: string;
  width: number;
  align?: 'left' | 'right' | 'center';
}
export type Cell = string | { image: Uint8Array | null; missing: string };

const PNG = [0x89, 0x50, 0x4e, 0x47];
const JPEG = [0xff, 0xd8, 0xff];
const startsWith = (b: Uint8Array, sig: number[]) => sig.every((x, i) => b[i] === x);
/** pdfkit embeds only PNG and JPEG; anything else (e.g. WebP) prints the "missing" text instead. */
export const isEmbeddableImage = (b: Uint8Array | null): b is Uint8Array => !!b && (startsWith(b, PNG) || startsWith(b, JPEG));

const PAD = 4;
const THUMB = 40;

/** Columns are scaled to the content width. A `total` row is printed bold under a rule. */
export function table(doc: Doc, columns: Column[], rows: Cell[][], total?: string[]): void {
  const left = doc.page.margins.left;
  const scale = contentWidth(doc) / columns.reduce((s, c) => s + c.width, 0);
  const widths = columns.map((c) => c.width * scale);
  const xs = widths.map((_, i) => left + widths.slice(0, i).reduce((s, w) => s + w, 0));
  const textHeight = (s: string, w: number, bold = false) => doc.font(bold ? 'bold' : 'body').fontSize(8.5).heightOfString(s || ' ', { width: w - 2 * PAD });
  const rowHeight = (cells: Cell[], bold = false) =>
    Math.max(...cells.map((c, i) => (typeof c === 'string' ? textHeight(c, widths[i]!, bold) : THUMB))) + 2 * PAD;
  const drawRow = (cells: Cell[], o: { bold?: boolean; fill?: string; color?: string }) => {
    const h = rowHeight(cells, o.bold);
    const y = doc.y;
    if (o.fill) doc.rect(left, y, contentWidth(doc), h).fill(o.fill);
    cells.forEach((c, i) => {
      const x = xs[i]!;
      const w = widths[i]!;
      if (typeof c === 'string') {
        write(doc, c, { size: 8.5, bold: o.bold, color: o.color, width: w - 2 * PAD, align: columns[i]!.align ?? 'left' }, x + PAD, y + PAD);
      } else if (isEmbeddableImage(c.image)) {
        doc.image(Buffer.from(c.image), x + PAD, y + PAD, { fit: [Math.min(THUMB, w - 2 * PAD), THUMB], align: 'center', valign: 'center' });
      } else {
        write(doc, c.missing, { size: 7.5, color: COLORS.muted, width: w - 2 * PAD }, x + PAD, y + PAD);
      }
    });
    doc.moveTo(left, y + h).lineTo(left + contentWidth(doc), y + h).lineWidth(0.5).strokeColor(COLORS.line).stroke();
    doc.y = y + h;
  };
  const headers = columns.map((c) => c.header);
  const head = () => drawRow(headers, { bold: true, fill: COLORS.sunken, color: COLORS.navy });
  // The header never sits alone at the foot of a page; a row that does not fit moves to a new page under a new header.
  ensureSpace(doc, rowHeight(headers, true) + (rows[0] ? rowHeight(rows[0]) : 0));
  head();
  for (const r of rows) {
    if (doc.y + rowHeight(r) > bottom(doc)) {
      doc.addPage();
      doc.y = doc.page.margins.top;
      head();
    }
    drawRow(r, {});
  }
  if (total) {
    ensureSpace(doc, rowHeight(total, true));
    drawRow(total, { bold: true });
  }
  doc.x = left;
  doc.moveDown(0.6);
}

/** Space the signature block needs: the gap above the lines, the lines and their captions. */
export const SIGNATURE_BLOCK_HEIGHT = 80;

/** Signature lines with captions, side by side. */
export function signatures(doc: Doc, captions: readonly string[]): void {
  ensureSpace(doc, SIGNATURE_BLOCK_HEIGHT);
  doc.moveDown(2.5);
  const left = doc.page.margins.left;
  const gap = 24;
  const w = (contentWidth(doc) - gap * (captions.length - 1)) / captions.length;
  const y = doc.y;
  captions.forEach((c, i) => {
    const x = left + i * (w + gap);
    doc.moveTo(x, y).lineTo(x + w, y).lineWidth(0.7).strokeColor(COLORS.muted).stroke();
    write(doc, c, { size: 8.5, color: COLORS.muted, width: w }, x, y + 4);
  });
  doc.x = left;
  doc.y = y + 24;
}

function watermark(doc: Doc): void {
  const { width, height } = doc.page;
  doc.save();
  doc.rotate(-40, { origin: [width / 2, height / 2] });
  doc.font('bold').fontSize(110).fillColor(COLORS.draft).fillOpacity(0.12);
  doc.text('DRAFT', 0, height / 2 - 70, { width, align: 'center', lineBreak: false });
  doc.restore();
}

/** Footer, page numbers and (when draft) the watermark on every page; returns the PDF bytes. */
export function finishDoc(doc: Doc, opts: RenderOptions, meta: DocMeta): Promise<Uint8Array> {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const savedBottom = doc.page.margins.bottom;
    // Writing inside the bottom margin would otherwise start a new page.
    doc.page.margins.bottom = 0;
    const left = doc.page.margins.left;
    const width = contentWidth(doc);
    const y = doc.page.height - 36;
    if (meta.note) write(doc, meta.note, { size: 7, color: COLORS.muted, width, lineBreak: false }, left, y - 18);
    doc.moveTo(left, y - 6).lineTo(left + width, y - 6).lineWidth(0.5).strokeColor(COLORS.line).stroke();
    write(doc, meta.footer, { size: 7.5, color: COLORS.muted, width: width - 90, lineBreak: false }, left, y);
    write(doc, `Page ${i - range.start + 1} of ${range.count}`, { size: 7.5, color: COLORS.muted, width: 90, align: 'right', lineBreak: false }, left + width - 90, y);
    if (opts.draft) watermark(doc);
    doc.page.margins.bottom = savedBottom;
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on('error', reject);
    doc.end();
  });
}
