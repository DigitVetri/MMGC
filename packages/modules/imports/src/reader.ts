/**
 * Synchronous, streaming reader for .xlsx and .csv files (≤ 20 MB).
 *
 * xlsx: fflate inflates each zip entry in chunks and sax parses the XML as it arrives, so a sheet is never held as a
 * whole document — rows are handed to the visitor one at a time. Shared strings, styles (to tell dates and percentages
 * from plain numbers) and the workbook are read in a first pass; merged ranges (listed after the rows in the sheet XML)
 * in a light second pass; rows in the third. Merged cells are filled into every cell of their range, marked with
 * `merge`, so callers can decide per column (fill a CID down; count a merged amount once).
 */
import { parse as parseCsv } from 'csv-parse/sync';
import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import sax from 'sax';
import { serialToIsoDate, type Cell, type CellKind } from './cells';

export type FileKind = 'xlsx' | 'csv';

export interface SheetVisitor {
  /** Return false to stop reading this sheet. `cells` is indexed by 0-based column; gaps are undefined. */
  row(rowNumber: number, cells: (Cell | undefined)[]): void | false;
}

export interface WorkbookInfo {
  sheets: { name: string; hidden: boolean }[];
  date1904: boolean;
}

/** Plain-English failure for a file that cannot be read at all. */
export class UnreadableFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnreadableFileError';
  }
}

/** Tells the format from the bytes (zip / OLE2 / text), not from the name or browser-supplied type. */
export function detectFileKind(bytes: Uint8Array): FileKind | 'xls' | null {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return 'xlsx';
  if (bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return 'xls';
  // Text: no NUL bytes in the first 4 KB.
  const head = bytes.subarray(0, 4096);
  if (head.length === 0) return null;
  for (const b of head) if (b === 0) return null;
  return 'csv';
}

/** Safety limits (a zip bomb or a runaway sheet fails with a plain message instead of exhausting the server). */
export interface ReaderLimits {
  /** Inflated bytes of one zip entry. */
  entryBytes: number;
  /** Inflated bytes of all entries read in one pass. */
  totalBytes: number;
  /** Rows across the workbook. */
  rows: number;
  /** Columns per sheet. */
  columns: number;
  /** Characters of shared strings. */
  sharedStringBytes: number;
  /** Merged ranges per sheet. */
  merges: number;
}
export const READER_LIMITS: ReaderLimits = {
  entryBytes: 300 * 1024 * 1024, totalBytes: 300 * 1024 * 1024, rows: 200_000, columns: 300, sharedStringBytes: 100 * 1024 * 1024, merges: 100_000,
};

const tooLarge = () => new UnreadableFileError('This file is too large once opened (it expands to more than the importer reads safely). Remove sheets you do not need, or split it, and upload again.');

export function readWorkbook(bytes: Uint8Array, kind: FileKind, visit: (sheet: string) => SheetVisitor | null, limits: Partial<ReaderLimits> = {}): WorkbookInfo {
  const l = { ...READER_LIMITS, ...limits };
  return kind === 'csv' ? readCsv(bytes, visit, l) : readXlsx(bytes, visit, l);
}

function rowLimit(l: ReaderLimits) {
  let n = 0;
  return () => {
    if (++n > l.rows) throw new UnreadableFileError(`This file has more than ${l.rows} rows. Split it into smaller files and import them one by one.`);
  };
}
const columnError = (l: ReaderLimits, sheet: string) =>
  new UnreadableFileError(`Sheet "${sheet}" has more than ${l.columns} columns. Delete the columns you do not need and upload again.`);

// ---------------------------------------------------------------- csv

export const CSV_SHEET_NAME = 'CSV';

function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    // Excel on Windows saves "CSV" in the ANSI code page.
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function detectDelimiter(text: string): string {
  const firstLines = text.split(/\r?\n/).filter((l) => l.trim() !== '').slice(0, 5).join('\n').replace(/"[^"]*"/g, '');
  const counts = [',', ';', '\t', '|'].map((d) => [d, firstLines.split(d).length - 1] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0]![1] > 0 ? counts[0]![0] : ',';
}

function readCsv(bytes: Uint8Array, visit: (sheet: string) => SheetVisitor | null, limits: ReaderLimits): WorkbookInfo {
  const info: WorkbookInfo = { sheets: [{ name: CSV_SHEET_NAME, hidden: false }], date1904: false };
  const visitor = visit(CSV_SHEET_NAME);
  if (!visitor) return info;
  const text = decodeText(bytes).replace(/^\uFEFF/, '');
  let records: string[][];
  try {
    records = parseCsv(text, {
      delimiter: detectDelimiter(text), relax_column_count: true, relax_quotes: true, skip_empty_lines: false, bom: true,
    }) as string[][];
  } catch {
    throw new UnreadableFileError('This CSV file could not be read. Open it in Excel, save it as .xlsx and upload that instead.');
  }
  const countRow = rowLimit(limits);
  for (let i = 0; i < records.length; i++) {
    countRow();
    if (records[i]!.length > limits.columns) throw columnError(limits, CSV_SHEET_NAME);
    const cells = records[i]!.map((v): Cell | undefined => (v.trim() === '' ? undefined : { text: v, kind: 'string' }));
    if (visitor.row(i + 1, cells) === false) break;
  }
  return info;
}

// ---------------------------------------------------------------- xlsx

const localName = (n: string) => n.slice(n.lastIndexOf(':') + 1);

/** Streams the named entries of the zip through `onText` (UTF-8 decoded chunks). */
function streamEntries(
  bytes: Uint8Array, wanted: (name: string) => boolean, onText: (name: string, text: string) => boolean | void, limits: ReaderLimits,
): void {
  // Errors from our own callbacks (the visitor, a damaged-XML report, a limit) pass through unchanged; only zip errors are reworded.
  const failed: { error: { e: unknown } | null } = { error: null };
  let total = 0;
  const unzip = new Unzip((file) => {
    if (!wanted(file.name)) {
      file.ondata = () => {};
      return;
    }
    const decoder = new TextDecoder('utf-8');
    let stopped = false;
    let entry = 0;
    file.ondata = (err, chunk, final) => {
      if (err) throw err;
      if (stopped) return;
      entry += chunk.length;
      total += chunk.length;
      if (entry > limits.entryBytes || total > limits.totalBytes) {
        failed.error = { e: tooLarge() };
        stopped = true;
        file.terminate();
        throw failed.error.e;
      }
      const text = decoder.decode(chunk, { stream: !final });
      let more: boolean | void;
      try {
        more = onText(file.name, final ? `${text}\u0000END` : text);
      } catch (e) {
        failed.error = { e };
        throw e;
      }
      if (more === false) {
        stopped = true;
        file.terminate();
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);
  try {
    unzip.push(bytes, true);
  } catch {
    if (failed.error) throw failed.error.e;
    throw new UnreadableFileError('This Excel file could not be opened. Save it again as .xlsx (Excel Workbook) and upload that.');
  }
}

const END = '\u0000END';
class StopSheet extends Error {}

/** Feeds chunks to a strict sax parser; END closes it. */
function xmlFeeder(handlers: {
  open?: (name: string, attrs: Record<string, string>) => void;
  text?: (t: string) => void;
  close?: (name: string) => void;
}): (chunk: string) => void {
  const p = sax.parser(true, { trim: false, normalize: false, position: false });
  p.onopentag = (node) => handlers.open?.(localName(node.name), node.attributes as Record<string, string>);
  p.ontext = (t) => handlers.text?.(t);
  p.oncdata = (t) => handlers.text?.(t);
  p.onclosetag = (name) => handlers.close?.(localName(name));
  p.onerror = () => {
    throw new UnreadableFileError('Part of this Excel file is damaged. Save it again as .xlsx and upload that.');
  };
  return (chunk: string) => {
    if (chunk.endsWith(END)) {
      p.write(chunk.slice(0, -END.length));
      p.close();
    } else p.write(chunk);
  };
}

// Built-in number formats that show a date or time (ECMA-376 18.8.30).
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const BUILTIN_PERCENT_FORMATS = new Set([9, 10]);

export function formatKind(numFmtId: number, code: string | undefined): CellKind {
  if (BUILTIN_DATE_FORMATS.has(numFmtId)) return 'date';
  if (BUILTIN_PERCENT_FORMATS.has(numFmtId)) return 'percent';
  if (!code) return 'number';
  const bare = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '').replace(/_./g, '');
  if (/[dmyhs]/i.test(bare.replace(/general/gi, ''))) return 'date';
  if (bare.includes('%')) return 'percent';
  return 'number';
}

interface WorkbookParts {
  sheets: { name: string; hidden: boolean; path: string }[];
  date1904: boolean;
  sharedStrings: string[];
  styleKinds: CellKind[];
}

function readParts(bytes: Uint8Array, limits: ReaderLimits): WorkbookParts {
  const sheetsRaw: { name: string; rid: string; hidden: boolean }[] = [];
  const rels = new Map<string, string>();
  const numFmts = new Map<number, string>();
  const xfFormats: number[] = [];
  const sharedStrings: string[] = [];
  let date1904 = false;

  let inCellXfs = false;
  let si: string | null = null;
  let stringChars = 0;
  let inT = false;
  let inRph = false;

  const feeders = new Map<string, (c: string) => void>([
    ['xl/workbook.xml', xmlFeeder({
      open: (n, a) => {
        if (n === 'sheet') sheetsRaw.push({ name: a.name ?? '', rid: a['r:id'] ?? a.id ?? '', hidden: (a.state ?? 'visible') !== 'visible' });
        if (n === 'workbookPr') date1904 = a.date1904 === '1' || a.date1904 === 'true';
      },
    })],
    ['xl/_rels/workbook.xml.rels', xmlFeeder({
      open: (n, a) => {
        if (n === 'Relationship' && a.Id && a.Target) rels.set(a.Id, a.Target);
      },
    })],
    ['xl/styles.xml', xmlFeeder({
      open: (n, a) => {
        if (n === 'numFmt' && a.numFmtId) numFmts.set(Number(a.numFmtId), a.formatCode ?? '');
        if (n === 'cellXfs') inCellXfs = true;
        if (n === 'xf' && inCellXfs) xfFormats.push(Number(a.numFmtId ?? 0));
      },
      close: (n) => {
        if (n === 'cellXfs') inCellXfs = false;
      },
    })],
    ['xl/sharedStrings.xml', xmlFeeder({
      open: (n) => {
        if (n === 'si') si = '';
        if (n === 'rPh') inRph = true;
        if (n === 't') inT = true;
      },
      text: (t) => {
        if (si !== null && inT && !inRph) si += t;
      },
      close: (n) => {
        if (n === 't') inT = false;
        if (n === 'rPh') inRph = false;
        if (n === 'si') {
          stringChars += (si ?? '').length;
          if (stringChars > limits.sharedStringBytes) throw tooLarge();
          sharedStrings.push(si ?? '');
          si = null;
        }
      },
    })],
  ]);
  streamEntries(bytes, (name) => feeders.has(name), (name, text) => feeders.get(name)!(text), limits);
  if (sheetsRaw.length === 0) throw new UnreadableFileError('This file has no sheets that can be read. Save it as .xlsx (Excel Workbook) and upload that.');

  const sheets = sheetsRaw.map((s, i) => {
    let target = rels.get(s.rid) ?? `worksheets/sheet${i + 1}.xml`;
    target = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    return { name: s.name, hidden: s.hidden, path: target.replace(/\/\.\//g, '/') };
  });
  const styleKinds = xfFormats.map((id) => formatKind(id, numFmts.get(id)));
  return { sheets, date1904, sharedStrings, styleKinds };
}

/** "AB12" -> { col: 27 (0-based), row: 12 } */
export function decodeRef(ref: string): { col: number; row: number } | null {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/.exec(ref.toUpperCase());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]!) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col: col - 1, row: Number(m[2]) };
}

export function columnLetter(col: number): string {
  let n = col + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

interface MergeRange { r1: number; c1: number; r2: number; c2: number }

function readMerges(bytes: Uint8Array, paths: Set<string>, limits: ReaderLimits): Map<string, MergeRange[]> {
  const out = new Map<string, MergeRange[]>();
  const tails = new Map<string, string>();
  const re = /<(?:\w+:)?mergeCell\b[^>]*?\bref="([A-Za-z]+\d+):([A-Za-z]+\d+)"/g;
  streamEntries(bytes, (n) => paths.has(n), (name, chunk) => {
    const text = (tails.get(name) ?? '') + chunk;
    let last = 0;
    for (const m of text.matchAll(re)) {
      const a = decodeRef(m[1]!);
      const b = decodeRef(m[2]!);
      if (a && b) {
        const list = out.get(name) ?? [];
        if (list.length >= limits.merges) throw new UnreadableFileError(`A sheet has more than ${limits.merges} merged ranges. Unmerge the cells (Home → Merge & Center → Unmerge) and upload again.`);
        list.push({ r1: Math.min(a.row, b.row), c1: Math.min(a.col, b.col), r2: Math.max(a.row, b.row), c2: Math.max(a.col, b.col) });
        out.set(name, list);
      }
      last = m.index + m[0].length;
    }
    // Keep a tail so a tag split across chunks is still found.
    tails.set(name, text.slice(Math.max(last, text.length - 200)));
  }, limits);
  return out;
}

/** Applies merged ranges to rows as they stream by (rows arrive in ascending order). */
class MergeFiller {
  /** Ranges sorted by first row; `next` points at the first range not yet started — O(rows + merges) overall. */
  private readonly ranges: MergeRange[];
  private next = 0;
  private active: { range: MergeRange; origin: Cell | undefined }[] = [];
  constructor(ranges: MergeRange[]) {
    this.ranges = ranges.filter((r) => !(r.r1 === r.r2 && r.c1 === r.c2)).sort((x, y) => x.r1 - y.r1);
  }
  /** Rows skipped in the XML still close ranges that ended before them. */
  apply(row: number, cells: (Cell | undefined)[]): void {
    if (this.active.length) this.active = this.active.filter((a) => a.range.r2 >= row);
    while (this.next < this.ranges.length && this.ranges[this.next]!.r1 <= row) {
      const range = this.ranges[this.next++]!;
      if (range.r2 >= row) this.active.push({ range, origin: undefined });
    }
    for (const a of this.active) {
      const { range } = a;
      if (range.r1 === row) a.origin = cells[range.c1];
      const origin = a.origin;
      if (!origin) continue;
      const merge = { vertical: range.r2 > range.r1, firstRow: range.r1, lastRow: range.r2, firstCol: range.c1, lastCol: range.c2 };
      for (let c = range.c1; c <= range.c2; c++) {
        const isOrigin = row === range.r1 && c === range.c1;
        cells[c] = isOrigin ? { ...origin, merge: { ...merge, origin: true } } : { text: origin.text, kind: origin.kind, merge: { ...merge, origin: false } };
      }
    }
  }
}

function readXlsx(bytes: Uint8Array, visit: (sheet: string) => SheetVisitor | null, limits: ReaderLimits): WorkbookInfo {
  const parts = readParts(bytes, limits);
  const countRow = rowLimit(limits);
  const info: WorkbookInfo = { sheets: parts.sheets.map((s) => ({ name: s.name, hidden: s.hidden })), date1904: parts.date1904 };
  const visitors = new Map<string, { visitor: SheetVisitor; name: string }>();
  for (const s of parts.sheets) {
    const v = visit(s.name);
    if (v) visitors.set(s.path, { visitor: v, name: s.name });
  }
  if (visitors.size === 0) return info;
  const merges = readMerges(bytes, new Set(visitors.keys()), limits);

  const feeders = new Map<string, (chunk: string) => void>();
  const stopped = new Set<string>();
  for (const [path, { visitor, name: sheetName }] of visitors) {
    const filler = new MergeFiller(merges.get(path) ?? []);
    let inSheetData = false;
    let rowNumber = 0;
    let cells: (Cell | undefined)[] = [];
    let nextCol = 0;
    let cell: { col: number; s: number; t: string } | null = null;
    let collecting: 'v' | 'f' | 't' | null = null;
    let v = '';
    let f = '';
    let inline = '';
    let inRph = false;
    let hasValue = false;
    feeders.set(path, xmlFeeder({
      open: (n, a) => {
        if (n === 'sheetData') inSheetData = true;
        if (!inSheetData) return;
        if (n === 'row') {
          rowNumber = a.r ? Number(a.r) : rowNumber + 1;
          cells = [];
          nextCol = 0;
        } else if (n === 'c') {
          const ref = a.r ? decodeRef(a.r) : null;
          cell = { col: ref ? ref.col : nextCol, s: Number(a.s ?? 0), t: a.t ?? 'n' };
          if (cell.col >= limits.columns) throw columnError(limits, sheetName);
          v = '';
          f = '';
          inline = '';
          hasValue = false;
        } else if (cell && n === 'v') {
          collecting = 'v';
          hasValue = true;
        } else if (cell && n === 'f') collecting = 'f';
        else if (cell && n === 'rPh') inRph = true;
        else if (cell && n === 't') {
          collecting = 't';
          hasValue = true;
        }
      },
      text: (t) => {
        if (collecting === 'v') v += t;
        else if (collecting === 'f') f += t;
        else if (collecting === 't' && !inRph) inline += t;
      },
      close: (n) => {
        if (n === 'sheetData') inSheetData = false;
        if (!inSheetData && n !== 'sheetData') return;
        if (n === 'v' || n === 'f' || n === 't') collecting = null;
        else if (n === 'rPh') inRph = false;
        else if (n === 'c' && cell) {
          const c = toCell(cell, v, inline, f, hasValue, parts);
          if (c) cells[cell.col] = c;
          nextCol = cell.col + 1;
          cell = null;
        } else if (n === 'row') {
          countRow();
          filler.apply(rowNumber, cells);
          if (visitor.row(rowNumber, cells) === false) throw new StopSheet();
        }
      },
    }));
  }
  streamEntries(bytes, (n) => feeders.has(n) && !stopped.has(n), (name, chunk) => {
    try {
      feeders.get(name)!(chunk);
    } catch (e) {
      if (e instanceof StopSheet) {
        stopped.add(name);
        return false;
      }
      throw e;
    }
  }, limits);
  return info;
}

function toCell(c: { s: number; t: string }, v: string, inline: string, f: string, hasValue: boolean, parts: WorkbookParts): Cell | undefined {
  const formula = f.trim() || undefined;
  if (!hasValue) return formula ? { text: '', kind: 'number', formula, uncalculated: true } : undefined;
  let cell: Cell;
  switch (c.t) {
    case 's': {
      const text = parts.sharedStrings[Number(v)] ?? '';
      cell = { text, kind: 'string' };
      break;
    }
    case 'inlineStr':
      cell = { text: inline, kind: 'string' };
      break;
    case 'str':
      cell = { text: v, kind: 'string' };
      break;
    case 'b':
      cell = { text: v.trim() === '1' ? 'TRUE' : 'FALSE', kind: 'bool' };
      break;
    case 'e':
      cell = { text: v.trim(), kind: 'error' };
      break;
    case 'd':
      cell = { text: v.trim().slice(0, 10), kind: 'date' };
      break;
    default: {
      const text = v.trim();
      const kind = parts.styleKinds[c.s] ?? 'number';
      const num = Number(text);
      if (kind === 'date' && Number.isFinite(num) && num >= 1 && num < 2_958_466) cell = { text: serialToIsoDate(num, parts.date1904), kind: 'date' };
      else cell = { text, kind: kind === 'percent' ? 'percent' : 'number' };
    }
  }
  if (cell.text.trim() === '' && !formula) return undefined;
  return formula ? { ...cell, formula } : cell;
}
