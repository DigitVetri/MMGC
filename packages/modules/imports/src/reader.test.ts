import { describe, expect, it } from 'vitest';
import { isValidAadhaar } from '@mmgc/domain';
import type { Cell } from './cells';
import { columnLetter, decodeRef, detectFileKind, formatKind, readWorkbook, UnreadableFileError, type FileKind } from './reader';
import { buildCsv, buildXlsx, fakeAadhaar } from './testing/sheets';

function readAll(bytes: Uint8Array, kind: FileKind) {
  const out: Record<string, { row: number; cells: (Cell | undefined)[] }[]> = {};
  const info = readWorkbook(bytes, kind, (sheet) => {
    out[sheet] = [];
    return { row: (row, cells) => { out[sheet]!.push({ row, cells: [...cells] }); } };
  });
  return { info, out };
}

describe('xlsx reader', () => {
  it('reads sheets, shared strings, numbers as written, dates, percentages and formulas', async () => {
    const bytes = await buildXlsx([
      {
        name: 'MASTER', startRow: 3,
        rows: [
          ['S.No', 'CID', 'Name', 'Loan date', 'ROI', 'Principal'],
          [1, 'CID0001', '  Kumar  ', new Date(Date.UTC(2024, 0, 12)), { percent: 0.02 }, 123456.78],
          [null, null, 'Total', null, null, { formula: 'SUM(F4:F4)', result: 123456.78 }],
        ],
      },
      { name: 'GOLD OPEN', rows: [['A'], ['b']], state: 'hidden' },
    ]);
    expect(detectFileKind(bytes)).toBe('xlsx');
    const { info, out } = readAll(bytes, 'xlsx');
    expect(info.sheets).toEqual([{ name: 'MASTER', hidden: false }, { name: 'GOLD OPEN', hidden: true }]);
    const rows = out.MASTER!;
    expect(rows.map((r) => r.row)).toEqual([3, 4, 5]);
    expect(rows[0]!.cells.map((c) => c?.text)).toEqual(['S.No', 'CID', 'Name', 'Loan date', 'ROI', 'Principal']);
    const data = rows[1]!.cells;
    expect(data[0]).toEqual({ text: '1', kind: 'number' });
    expect(data[2]).toEqual({ text: '  Kumar  ', kind: 'string' });
    expect(data[3]).toEqual({ text: '2024-01-12', kind: 'date' });
    expect(data[4]).toEqual({ text: '0.02', kind: 'percent' });
    expect(data[5]).toEqual({ text: '123456.78', kind: 'number' });
    expect(rows[2]!.cells[5]).toMatchObject({ text: '123456.78', formula: 'SUM(F4:F4)' });
    expect(rows[2]!.cells[0]).toBeUndefined();
  });

  it('fills merged ranges and marks origin / copies (vertical CID, horizontal header)', async () => {
    const bytes = await buildXlsx([{
      name: 'S',
      rows: [
        ['Pending', null, 'CID'],
        ['Principal', 'Int', null],
        [100, 5, 'CID0007'],
        [200, 6, null],
      ],
      merges: ['A1:B1', 'C3:C4'],
    }]);
    const { out } = readAll(bytes, 'xlsx');
    const rows = out.S!;
    expect(rows[0]!.cells[0]).toMatchObject({ text: 'Pending', merge: { origin: true, vertical: false } });
    expect(rows[0]!.cells[1]).toMatchObject({ text: 'Pending', merge: { origin: false, vertical: false } });
    expect(rows[2]!.cells[2]).toMatchObject({ text: 'CID0007', merge: { origin: true, vertical: true, firstRow: 3, lastRow: 4 } });
    expect(rows[3]!.cells[2]).toMatchObject({ text: 'CID0007', merge: { origin: false, vertical: true } });
  });

  it('a formula with no saved result is marked (the file was not calculated / saved in Excel)', async () => {
    const bytes = await buildXlsx([{ name: 'F', rows: [['A', 'B'], [1, { formula: 'A2*2' }]] }]);
    const { out } = readAll(bytes, 'xlsx');
    expect(out.F![1]!.cells[1]).toMatchObject({ text: '', formula: 'A2*2', uncalculated: true });
  });

  it('a visitor can stop early and skip sheets', async () => {
    const bytes = await buildXlsx([{ name: 'A', rows: Array.from({ length: 50 }, (_, i) => [i]) }, { name: 'B', rows: [[1]] }]);
    const seen: number[] = [];
    readWorkbook(bytes, 'xlsx', (s) => (s === 'A' ? { row: (r) => { seen.push(r); return r < 5 ? undefined : false; } } : null));
    expect(seen).toEqual([1, 2, 3, 4, 5]);
  });

  it('lets errors from the visitor through and rewords a damaged file', async () => {
    const bytes = await buildXlsx([{ name: 'A', rows: [[1]] }]);
    expect(() => readWorkbook(bytes, 'xlsx', () => ({ row: () => { throw new RangeError('mine'); } }))).toThrow(RangeError);
    const broken = bytes.slice(0, 200);
    expect(() => readWorkbook(broken, 'xlsx', () => null)).toThrow(UnreadableFileError);
  });

  it('number format kinds', () => {
    expect(formatKind(14, undefined)).toBe('date');
    expect(formatKind(164, 'dd/mm/yyyy')).toBe('date');
    expect(formatKind(165, '#,##0.00')).toBe('number');
    expect(formatKind(166, '"Rs."#,##0')).toBe('number');
    expect(formatKind(10, undefined)).toBe('percent');
    expect(formatKind(0, 'General')).toBe('number');
    expect(decodeRef('AB12')).toEqual({ col: 27, row: 12 });
    expect(columnLetter(27)).toBe('AB');
  });
});

describe('reader limits (zip bombs, huge sheets)', () => {
  const visitAll = () => ({ row: () => {} });
  it('caps inflated bytes per entry and overall, rows, columns, shared-string bytes and merges, in plain English', async () => {
    const many = await buildXlsx([{ name: 'A', rows: Array.from({ length: 300 }, (_, i) => [`row text ${i}`, i, i * 2]) }]);
    expect(() => readWorkbook(many, 'xlsx', visitAll, { entryBytes: 4_000 })).toThrow(UnreadableFileError);
    expect(() => readWorkbook(many, 'xlsx', visitAll, { entryBytes: 4_000 })).toThrow(/too large once opened/);
    expect(() => readWorkbook(many, 'xlsx', visitAll, { totalBytes: 6_000 })).toThrow(/too large once opened/);
    expect(() => readWorkbook(many, 'xlsx', visitAll, { rows: 100 })).toThrow(/more than 100 rows/);
    expect(() => readWorkbook(many, 'xlsx', visitAll, { sharedStringBytes: 500 })).toThrow(UnreadableFileError);
    const wide = await buildXlsx([{ name: 'W', rows: [Array.from({ length: 12 }, (_, i) => i)] }]);
    expect(() => readWorkbook(wide, 'xlsx', visitAll, { columns: 10 })).toThrow(/more than 10 columns/);
    const merged = await buildXlsx([{ name: 'M', rows: Array.from({ length: 20 }, () => [1, 2]), merges: Array.from({ length: 20 }, (_, i) => `A${i + 1}:B${i + 1}`) }]);
    expect(() => readWorkbook(merged, 'xlsx', visitAll, { merges: 5 })).toThrow(/merged/);
    // Within limits, everything reads.
    expect(() => readWorkbook(many, 'xlsx', visitAll)).not.toThrow();
    const csv = buildCsv(Array.from({ length: 50 }, (_, i) => [i, 'x']));
    expect(() => readWorkbook(csv, 'csv', visitAll, { rows: 10 })).toThrow(/more than 10 rows/);
  });

  it('merged ranges are applied in one pass (many merges, many rows stay fast)', async () => {
    const rows = Array.from({ length: 4000 }, (_, i) => [`CID${String(i).padStart(4, '0')}`, i]);
    const merges = Array.from({ length: 2000 }, (_, i) => `A${i * 2 + 1}:A${i * 2 + 2}`);
    const bytes = await buildXlsx([{ name: 'M', rows, merges }]);
    const t0 = Date.now();
    let copies = 0;
    readWorkbook(bytes, 'xlsx', () => ({ row: (_r, cells) => { if (cells[0]?.merge && !cells[0].merge.origin) copies++; } }));
    expect(copies).toBe(2000);
    expect(Date.now() - t0).toBeLessThan(3_000);
  });
});

describe('csv reader', () => {
  it('reads quoted fields, ; delimiter and BOM; empty cells are undefined', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...buildCsv([['CID', 'Name', 'Amt'], ['CID0001', 'Kumar; R', '1,23,456'], ['', '', '']], ';')]);
    expect(detectFileKind(bytes)).toBe('csv');
    const { out } = readAll(bytes, 'csv');
    expect(out.CSV!.map((r) => r.cells.map((c) => c?.text))).toEqual([['CID', 'Name', 'Amt'], ['CID0001', 'Kumar; R', '1,23,456'], [undefined, undefined, undefined]]);
  });
  it('rejects old .xls files by their bytes', () => {
    expect(detectFileKind(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1]))).toBe('xls');
    expect(detectFileKind(new Uint8Array([0, 1, 2]))).toBeNull();
  });
});

describe('test helpers', () => {
  it('fake Aadhaar numbers pass the Verhoeff check', () => {
    for (let i = 1; i < 30; i++) expect(isValidAadhaar(fakeAadhaar(i))).toBe(true);
  });
});
