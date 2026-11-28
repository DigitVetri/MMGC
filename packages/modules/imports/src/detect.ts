/**
 * Sheet and header detection for messy workbooks: the header row is found by scoring the first rows (titles, blank
 * spacer rows and notes above it are skipped), a merged group header above it ("Pending" over "Principal | Int") is
 * combined, blank headers become "Column F", repeated names get " (2)", and repeated header rows further down
 * (printed sheets) are recognised. Every column with data is listed — nothing is dropped silently.
 */
import type { Cell } from './cells';
import { columnLetter, readWorkbook, type FileKind } from './reader';
import { normaliseHeader, ruleMatch } from './synonyms';
import type { DetectedSheet } from './types';

/** Rows looked at to find the header. */
const HEADER_SCAN_ROWS = 40;

export interface SheetLayout extends DetectedSheet {
  /** 0-based sheet column for each header (same order as headers). */
  columns: number[];
  /** Row of a merged group header combined into the headers, if any. */
  groupRow: number | null;
  hidden: boolean;
}

export interface WorkbookScan {
  layouts: SheetLayout[];
  /** Sheets that could not be used, with why (announced in the report). */
  unreadable: { sheet: string; reason: 'NO_HEADER' | 'EMPTY' }[];
  date1904: boolean;
  /** sheet -> header -> first non-empty values (raw; mask before any AI call). */
  samples: Record<string, Record<string, string[]>>;
}

interface BufRow { row: number; cells: (Cell | undefined)[] }

const hasLetter = (t: string) => /\p{L}/u.test(t);
const clean = (t: string) => t.replace(/\s+/g, ' ').trim();
const filled = (c: Cell | undefined): c is Cell => !!c && c.text.trim() !== '';

function rowScore(r: BufRow): number {
  const texts = new Set<string>();
  const hits = new Set<string>();
  let numbers = 0;
  for (const c of r.cells) {
    if (!filled(c)) continue;
    if (c.kind === 'string' && hasLetter(c.text)) {
      const t = clean(c.text);
      texts.add(t.toLowerCase());
      if (ruleMatch(t)) hits.add(t.toLowerCase());
    } else numbers++;
  }
  if (texts.size < 2) return -Infinity;
  return hits.size * 3 + texts.size - numbers;
}

/** A merged range across 2+ columns but less than half the width (a title spans the whole sheet). */
function groupRanges(r: BufRow, width: number): { c1: number; c2: number }[] {
  const out: { c1: number; c2: number }[] = [];
  for (const c of r.cells) {
    if (!c?.merge?.origin || c.merge.vertical) continue;
    const span = c.merge.lastCol - c.merge.firstCol + 1;
    if (span >= 2 && span < Math.max(3, width / 2)) out.push({ c1: c.merge.firstCol, c2: c.merge.lastCol });
  }
  return out;
}

const hasNumbers = (r: BufRow) => r.cells.some((c) => filled(c) && c.kind !== 'string');

/** True when `lower` has its own text under one of `upper`'s group ranges. */
function pairs(upper: BufRow, lower: BufRow, width: number): boolean {
  if (upper.row + 1 !== lower.row || hasNumbers(lower)) return false;
  return groupRanges(upper, width).some((g) => {
    for (let c = g.c1; c <= g.c2; c++) {
      const cell = lower.cells[c];
      if (filled(cell) && hasLetter(cell.text) && !(cell.merge && !cell.merge.origin && cell.merge.firstRow < lower.row)) return true;
    }
    return false;
  });
}

interface HeaderPick { header: BufRow; group: BufRow | null }

function pickHeader(rows: BufRow[]): HeaderPick | null {
  let best = -1;
  let bestScore = -Infinity;
  rows.forEach((r, i) => {
    const s = rowScore(r);
    if (s > bestScore) {
      bestScore = s;
      best = i;
    }
  });
  if (best < 0) return null;
  const r = rows[best]!;
  const width = r.cells.filter(filled).length;
  const next = rows[best + 1];
  if (next && pairs(r, next, width)) return { header: next, group: r };
  const prev = rows[best - 1];
  if (prev && pairs(prev, r, width)) return { header: r, group: prev };
  return { header: r, group: null };
}

function headerName(pick: HeaderPick, col: number): string | null {
  const lower = pick.header.cells[col];
  const upper = pick.group?.cells[col];
  const lowerText = filled(lower) ? clean(lower.text) : '';
  const upperText = filled(upper) ? clean(upper.text) : '';
  const lowerIsCopyOfUpper = !!lower?.merge && !lower.merge.origin && lower.merge.firstRow < pick.header.row;
  const upperIsGroup = !!upper?.merge && !upper.merge.vertical && upper.merge.lastCol > upper.merge.firstCol;
  if (lowerText && upperText && upperIsGroup && !lowerIsCopyOfUpper) return `${upperText} ${lowerText}`;
  if (lowerText) return lowerText;
  if (upperText) return upperText;
  return null;
}

/** Same words as the header row in most filled cells (a header printed again further down). */
function isRepeatedHeader(cells: (Cell | undefined)[], pick: HeaderPick): boolean {
  let n = 0;
  let same = 0;
  cells.forEach((c, i) => {
    if (!filled(c)) return;
    n++;
    const t = normaliseHeader(c.text);
    const a = pick.header.cells[i];
    const b = pick.group?.cells[i];
    if ((filled(a) && normaliseHeader(a.text) === t) || (filled(b) && normaliseHeader(b.text) === t)) same++;
  });
  return same >= 2 && same / n >= 0.6;
}

interface SheetState {
  name: string;
  hidden: boolean;
  buffer: BufRow[];
  pick: HeaderPick | null;
  decided: boolean;
  dataRows: number;
  dataCols: Set<number>;
  samples: Map<number, string[]>;
  sawAny: boolean;
}

function finishHeader(st: SheetState) {
  st.decided = true;
  st.pick = pickHeader(st.buffer);
}

function absorb(st: SheetState, r: BufRow, sampleCount: number) {
  if (!st.pick || r.row <= st.pick.header.row) return;
  if (isRepeatedHeader(r.cells, st.pick)) return;
  st.dataRows++;
  r.cells.forEach((c, i) => {
    if (!filled(c)) return;
    st.dataCols.add(i);
    if (sampleCount > 0) {
      const list = st.samples.get(i) ?? [];
      if (list.length < sampleCount) list.push(c.text.trim());
      st.samples.set(i, list);
    }
  });
}

function layoutOf(st: SheetState): SheetLayout | null {
  if (!st.pick) return null;
  const cols = new Set<number>(st.dataCols);
  st.pick.header.cells.forEach((c, i) => { if (filled(c)) cols.add(i); });
  st.pick.group?.cells.forEach((c, i) => { if (filled(c) && cols.size > 0 && i <= Math.max(...cols)) cols.add(i); });
  const columns = [...cols].sort((a, b) => a - b);
  const seen = new Map<string, number>();
  const headers = columns.map((col) => {
    const base = headerName(st.pick!, col) ?? `Column ${columnLetter(col)}`;
    const key = base.toLowerCase();
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n === 1 ? base : `${base} (${n})`;
  });
  return { sheet: st.name, headerRow: st.pick.header.row, headers, dataRowCount: st.dataRows, columns, groupRow: st.pick.group?.row ?? null, hidden: st.hidden };
}

/** Reads the whole workbook once: layouts (header row, headers, data row count) and optional samples per column. */
export function scanWorkbook(bytes: Uint8Array, kind: FileKind, opts: { samples?: number } = {}): WorkbookScan {
  const sampleCount = opts.samples ?? 0;
  const states: SheetState[] = [];
  const info = readWorkbook(bytes, kind, (name) => {
    const st: SheetState = { name, hidden: false, buffer: [], pick: null, decided: false, dataRows: 0, dataCols: new Set(), samples: new Map(), sawAny: false };
    states.push(st);
    return {
      row: (row, cells) => {
        if (!cells.some(filled)) return;
        st.sawAny = true;
        const r = { row, cells: [...cells] };
        if (!st.decided) {
          st.buffer.push(r);
          if (st.buffer.length >= HEADER_SCAN_ROWS) {
            finishHeader(st);
            for (const b of st.buffer) absorb(st, b, sampleCount);
          }
          return;
        }
        absorb(st, r, sampleCount);
      },
    };
  });
  const hiddenByName = new Map(info.sheets.map((s) => [s.name, s.hidden]));
  const scan: WorkbookScan = { layouts: [], unreadable: [], date1904: info.date1904, samples: {} };
  for (const st of states) {
    st.hidden = hiddenByName.get(st.name) ?? false;
    if (!st.decided) {
      finishHeader(st);
      for (const b of st.buffer) absorb(st, b, sampleCount);
    }
    const layout = st.sawAny ? layoutOf(st) : null;
    if (!layout) {
      scan.unreadable.push({ sheet: st.name, reason: st.sawAny ? 'NO_HEADER' : 'EMPTY' });
      continue;
    }
    scan.layouts.push(layout);
    if (sampleCount > 0) {
      const byHeader: Record<string, string[]> = {};
      layout.columns.forEach((col, i) => { byHeader[layout.headers[i]!] = st.samples.get(col) ?? []; });
      scan.samples[layout.sheet] = byHeader;
    }
  }
  return scan;
}

export interface DataRow {
  layout: SheetLayout;
  rowNumber: number;
  /** Cells aligned with layout.headers. */
  cells: (Cell | undefined)[];
  repeatedHeader: boolean;
}

/** Streams every non-empty row below the header of the given layouts (re-reads the file; detection is deterministic). */
export function forEachDataRow(bytes: Uint8Array, kind: FileKind, layouts: SheetLayout[], visit: (r: DataRow) => void): void {
  const bySheet = new Map(layouts.map((l) => [l.sheet, l]));
  readWorkbook(bytes, kind, (name) => {
    const layout = bySheet.get(name);
    if (!layout) return null;
    const headerRows: BufRow[] = [];
    return {
      row: (rowNumber, cells) => {
        if (rowNumber === layout.headerRow || rowNumber === layout.groupRow) headerRows.push({ row: rowNumber, cells: [...cells] });
        if (rowNumber <= layout.headerRow || !cells.some(filled)) return;
        const pick: HeaderPick = {
          header: headerRows.find((h) => h.row === layout.headerRow) ?? { row: layout.headerRow, cells: [] },
          group: headerRows.find((h) => h.row === layout.groupRow) ?? null,
        };
        visit({ layout, rowNumber, cells: layout.columns.map((c) => cells[c]), repeatedHeader: isRepeatedHeader(cells, pick) });
      },
    };
  });
}
