/**
 * Synthetic spreadsheets for tests. Every name, number and amount here is made up; no real MMGC data.
 * Built with exceljs so the files look like what Excel writes (shared strings, styles, merged ranges, formulas).
 */
import ExcelJS from 'exceljs';

export type SheetValue = string | number | Date | null | undefined | { formula: string; result?: number | string } | { percent: number };

export interface SheetSpec {
  name: string;
  rows: SheetValue[][];
  /** "A1:B2" ranges. */
  merges?: string[];
  /** Rows (1-based) to leave out entirely before the first row of `rows` (title area). */
  startRow?: number;
  state?: 'visible' | 'hidden';
  /** Number format per 1-based column, e.g. { 9: 'dd/mm/yyyy' }. */
  numFmt?: Record<number, string>;
}

export async function buildXlsx(sheets: SheetSpec[]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  for (const spec of sheets) {
    const ws = wb.addWorksheet(spec.name, { state: spec.state ?? 'visible' });
    const start = spec.startRow ?? 1;
    spec.rows.forEach((values, i) => {
      const row = ws.getRow(start + i);
      values.forEach((v, j) => {
        if (v === null || v === undefined) return;
        const cell = row.getCell(j + 1);
        if (typeof v === 'object' && 'percent' in v) {
          cell.value = v.percent;
          cell.numFmt = '0.00%';
        } else if (typeof v === 'object' && 'formula' in v) {
          cell.value = { formula: v.formula, result: v.result } as ExcelJS.CellFormulaValue;
        } else {
          cell.value = v;
          if (v instanceof Date) cell.numFmt = spec.numFmt?.[j + 1] ?? 'dd-mm-yyyy';
          else if (spec.numFmt?.[j + 1]) cell.numFmt = spec.numFmt[j + 1]!;
        }
      });
      row.commit();
    });
    for (const m of spec.merges ?? []) ws.mergeCells(m);
  }
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}

export function buildCsv(rows: (string | number | null)[][], delimiter = ','): Uint8Array {
  const esc = (v: string | number | null) => {
    const s = v === null ? '' : String(v);
    return /[",\n;\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return new TextEncoder().encode(rows.map((r) => r.map(esc).join(delimiter)).join('\r\n'));
}

/** Valid made-up Aadhaar numbers (Verhoeff check digit computed), for vault tests. */
export function fakeAadhaar(seed: number): string {
  const D = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
    [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
    [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
  ];
  const P = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
    [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
  ];
  const INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];
  const body = `5${String(seed).padStart(10, '0')}`.slice(0, 11);
  let c = 0;
  const rev = body.split('').reverse();
  for (let i = 0; i < rev.length; i++) c = D[c]![P[(i + 1) % 8]![Number(rev[i])]!]!;
  return body + String(INV[c]);
}
