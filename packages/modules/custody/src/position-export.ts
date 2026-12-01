// Owner: Stage 4 track D (position export). Replace the body, keep the signature.
// The gold position as an Excel workbook: a summary sheet (every number of the screen) and a lots sheet (the lots
// behind them, with their purity lines). Built from the same snapshot as the screen, so the two always agree. Every
// word in the workbook comes from the caller's messages (query.labels); no customer data is written (lot numbers, loan
// sub-heads, places and staff names only). Audited 'custody.position_exported' (counts only).
import { z } from 'zod';
import type { DbOrTx } from '@mmgc/db';
import { goldPositionQuerySchema, todayIST } from '@mmgc/domain';
import { dayLabel } from '@mmgc/lending';
import { ValidationError, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { concernKeyOf, placeKeyOf, type PositionLotData } from './d-position-core';
import { lotsBehind, positionBranch, positionFromSnapshot, positionSnapshot } from './position';
import type { GoldPosition, PositionTotalsRow } from './types';

const label = z.string().min(1).max(200);
/** Every word the workbook shows (the route passes them from messages/en/goldPosition.json). */
export const positionExportLabelsSchema = z.object({
  sheetSummary: label, sheetLots: label, title: label,
  /** Templates: {date} becomes the rate date (rateAt / rateOlder) or asOf (rateNone); {count} the imported loans without a lot. */
  rateAt: label, rateOlder: label, rateNone: label, importedLine: label,
  sections: z.object({ location: label, concern: label, purity: label, status: label, other: label }),
  columns: z.object({
    group: label, count: label, netGrams: label, valueRupees: label, lotNo: label, place: label, concern: label, loanSubHead: label, status: label,
    frozen: label, purities: label,
  }),
  /** The fixed rows by key (TOTAL, TRANSIT, INSTITUTION, FROZEN, STATUS:…, OWNER:…, NO_OPEN_LOAN, PURITY:UNSPLIT, OTHER:…). */
  fixed: z.record(z.string().max(40), label),
  statuses: z.record(z.string().max(20), label),
  yes: label, notValued: label,
});
export type PositionExportLabels = z.output<typeof positionExportLabelsSchema>;
const exportQuerySchema = goldPositionQuerySchema.extend({ labels: positionExportLabelsSchema });

/** Above this a double cannot hold every paisa exactly: such amounts are written as exact text. */
const EXACT_NUMBER_LIMIT = 10n ** 15n;
const INR_FORMAT = '[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;##,##0.00';

/** Paise → a rupee number for a cell, through exact decimal text (money is never computed as a float). */
export function paiseCellValue(paise: bigint): number | string {
  const abs = paise < 0n ? -paise : paise;
  const text = `${paise < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  return abs >= EXACT_NUMBER_LIMIT ? text : Number(text);
}
/** mg → grams with 3 decimals, through exact decimal text. */
export function gramsCellValue(mg: number): number {
  const abs = Math.abs(mg);
  return Number(`${mg < 0 ? '-' : ''}${Math.trunc(abs / 1000)}.${String(abs % 1000).padStart(3, '0')}`);
}

type Cell = { value?: string | number; type?: StringConstructor | NumberConstructor; format?: string; fontWeight?: 'bold'; align?: 'right' } | null;
const text = (v: string | null | undefined, bold = false): Cell => (v ? { value: v, type: String, fontWeight: bold ? 'bold' : undefined } : null);
const num = (n: number, bold = false): Cell => ({ value: n, type: Number, fontWeight: bold ? 'bold' : undefined });
const grams = (mg: number, bold = false): Cell => ({ value: gramsCellValue(mg), type: Number, format: '#,##0.000', fontWeight: bold ? 'bold' : undefined });
const money = (paise: bigint | null, L: PositionExportLabels, bold = false): Cell => {
  if (paise === null) return text(L.notValued);
  const v = paiseCellValue(paise);
  return typeof v === 'string'
    ? { value: v, type: String, align: 'right', fontWeight: bold ? 'bold' : undefined }
    : { value: v, type: Number, format: INR_FORMAT, fontWeight: bold ? 'bold' : undefined };
};

/** Builds the workbook bytes (pure but for the writer). */
export async function buildPositionWorkbook(p: GoldPosition, lots: readonly { lot: PositionLotData; place: string; concern: string; value: bigint | null }[],
  L: PositionExportLabels, purityLabel: (ppt: number) => string): Promise<Uint8Array> {
  const rateLine = p.rateDate === null ? L.rateNone.replace('{date}', dayLabel(p.asOf))
    : (p.rateDate === p.asOf ? L.rateAt : L.rateOlder).replace('{date}', dayLabel(p.rateDate));
  const name = (r: PositionTotalsRow) => L.fixed[r.key] ?? r.label;
  const head = (h: string): Cell[] => [text(h, true), text(L.columns.count, true), text(L.columns.netGrams, true), text(L.columns.valueRupees, true)];
  const line = (r: PositionTotalsRow, bold = false): Cell[] => [text(name(r), bold), num(r.count, bold), grams(r.netMg, bold), money(r.valuePaise, L, bold)];
  const blank: Cell[] = [null, null, null, null];
  const summary: Cell[][] = [
    [text(L.title, true), null, null, null], [text(rateLine), null, null, null],
    ...(p.importedLoansWithoutLot > 0 ? [[text(L.importedLine.replace('{count}', String(p.importedLoansWithoutLot))), null, null, null]] : []), blank,
    head(L.columns.group), line(p.total, true), blank,
    head(L.sections.location), ...p.byLocation.map((r) => line(r)), line(p.inTransit), line(p.institutions), blank,
    head(L.sections.concern), ...p.byConcern.map((r) => line(r)), blank,
    head(L.sections.purity), ...p.byPurity.map((r) => line(r)), blank,
    head(L.sections.status), ...p.byStatus.map((r) => line(r)), blank,
    head(L.sections.other), line(p.frozen),
  ];
  const c = L.columns;
  const lotRows: Cell[][] = [
    [c.lotNo, c.place, c.concern, c.loanSubHead, c.status, c.frozen, c.netGrams, c.valueRupees, c.purities].map((h) => text(h, true)),
    ...lots.map(({ lot, place, concern, value }) => [
      text(lot.lotNo), text(place), text(concern), text(lot.loanSubHead), text(L.statuses[lot.status] ?? lot.status), lot.frozen ? text(L.yes) : null,
      grams(lot.referenceNetMg), money(value, L),
      text(lot.lines.map((x) => `${purityLabel(x.purityPpt)}: ${gramsCellValue(x.netMg).toFixed(3)} g`).join('; ') || null),
    ]),
  ];
  // Loaded on first use, so importing @mmgc/custody never pulls the Excel writer (node:stream) into other bundles.
  const { default: writeXlsxFile } = await import('write-excel-file/node');
  const buffer = await writeXlsxFile([
    { data: summary as never, sheet: L.sheetSummary.slice(0, 31), columns: [{ width: 44 }, { width: 10 }, { width: 16 }, { width: 20 }] },
    { data: lotRows as never, sheet: L.sheetLots.slice(0, 31), stickyRowsCount: 1,
      columns: [{ width: 12 }, { width: 36 }, { width: 24 }, { width: 14 }, { width: 14 }, { width: 8 }, { width: 14 }, { width: 18 }, { width: 40 }] },
  ]).toBuffer();
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

/** goldPosition.view — the position as .xlsx (write-excel-file), audited 'custody.position_exported'. */
export async function exportPosition(db: DbOrTx, actor: Actor, query: unknown): Promise<{ fileName: string; bytes: Uint8Array }> {
  const q = parseInput(exportQuerySchema, query);
  const branchId = positionBranch(actor, q.branchId);
  if (q.asOf > todayIST()) throw new ValidationError('The gold position can be valued up to today.', { asOf: 'Choose today or an earlier day' });
  const snap = await positionSnapshot(db, branchId, q.asOf);
  const position = positionFromSnapshot(snap, q.asOf);
  const concernName = new Map(position.byConcern.map((r) => [r.key, q.labels.fixed[r.key] ?? r.label]));
  const placeOf = (lot: PositionLotData, fallback: string) => {
    const k = placeKeyOf(lot);
    if (k === 'TRANSIT') return [q.labels.fixed.TRANSIT ?? fallback, lot.holderName].filter(Boolean).join(' — ');
    return k.startsWith('LOCATION:') ? fallback : q.labels.fixed[k] ?? fallback;
  };
  const lots = lotsBehind(snap, {}).map(({ lot, row }) => ({
    lot, place: placeOf(lot, row.placeLabel), concern: concernName.get(concernKeyOf(lot)) ?? '', value: row.valuePaise,
  }));
  const bytes = await buildPositionWorkbook(position, lots, q.labels, snap.purityLabel);
  await recordAudit(db, {
    actorStaffId: actor.staffId, action: 'custody.position_exported', entityType: 'gold_position', entityId: null,
    after: { asOf: q.asOf, branchId, lots: position.total.count, netMg: position.total.netMg }, ip: actor.ip,
  });
  return { fileName: `gold-position-${q.asOf}${branchId ? '-branch' : ''}.xlsx`, bytes };
}
