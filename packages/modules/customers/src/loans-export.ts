// Owner: T4 (Customer 360, F4). Excel export of a customer's grouped loans table.
import type { Cell, Row } from 'write-excel-file/node';
import { customers, eq, type DbOrTx } from '@mmgc/db';
import { LOAN_TYPES, todayIST, type LoanStatus, type LoanType } from '@mmgc/domain';
import { recordAudit, type Actor } from '@mmgc/platform';
import { getCustomerRef } from './access';
import { interestDueOf } from './loan-balances';
import { listCustomerLoans } from './loans-read';
import type { CustomerLoanRow } from './types';

export interface LoanGroupSubtotal {
  principalPaise: bigint;
  pendingPrincipalPaise: bigint;
  pendingInterestPaise: bigint;
  /** pending principal + pending interest (penal included) */
  totalPaise: bigint;
}

export interface LoanGroup {
  type: LoanType;
  loans: CustomerLoanRow[];
  subtotal: LoanGroupSubtotal;
}

const subtotalOf = (rows: readonly CustomerLoanRow[]): LoanGroupSubtotal => {
  const s = { principalPaise: 0n, pendingPrincipalPaise: 0n, pendingInterestPaise: 0n, totalPaise: 0n };
  for (const l of rows) {
    s.principalPaise += l.principalPaise;
    s.pendingPrincipalPaise += l.balance.principalPaise;
    s.pendingInterestPaise += interestDueOf(l.balance); // penal is interest due too (so principal + interest = total)
    s.totalPaise += l.balance.totalPaise;
  }
  return s;
};

/** F4: loans grouped by type (GOLD/UNSECURED/BIKE/CAR order, empty types left out) with per-type subtotals. Pure. */
export function groupLoansByType(loanRows: readonly CustomerLoanRow[]): LoanGroup[] {
  return LOAN_TYPES.map((type) => {
    const of = loanRows.filter((l) => l.type === type);
    return { type, loans: of, subtotal: subtotalOf(of) };
  }).filter((g) => g.loans.length > 0);
}

/** Grand total across groups. Pure. */
export function grandTotalOf(groups: readonly LoanGroup[]): LoanGroupSubtotal {
  return subtotalOf(groups.flatMap((g) => g.loans));
}

/**
 * Paise -> rupees as a spreadsheet number, via exact decimal text ("80000.50" -> 80000.5). Only for writing numeric
 * Excel cells; money is never computed as a JS number.
 */
export function paiseToRupeesNumber(paise: bigint): number {
  const neg = paise < 0n;
  const abs = neg ? -paise : paise;
  const text = `${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  const n = Number(text);
  return neg ? -n : n;
}

/** Every user-facing string in the workbook (the caller passes them from its messages). */
export interface LoansExportLabels {
  sheetName: string;
  title: (cid: string, customerName: string) => string;
  generatedOn: (date: string) => string;
  columns: {
    number: string; sno: string; type: string; concern: string; subHead: string; status: string; loanDate: string; roi: string;
    principal: string; pendingPrincipal: string; pendingInterest: string; totalDue: string; asOf: string; monthsDue: string;
    lastPaidDate: string; lastPaidAmount: string; vehicle: string; followBy: string; support: string;
  };
  types: Record<LoanType, string>;
  statuses: Record<LoanStatus, string>;
  subtotal: (typeLabel: string) => string;
  grandTotal: string;
  /** Written in a row whose balance could not be read (instead of zero amounts). */
  balanceUnreadable: string;
}

/** Indian digit grouping (12,34,56,789.00). */
const INR_FORMAT = '[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;##,##0.00';
const COLUMN_WIDTHS = [5, 7, 10, 9, 14, 9, 11, 8, 14, 14, 14, 14, 11, 8, 12, 13, 14, 16, 16];

/** Above this a double cannot hold every paisa exactly: such amounts are written as exact text. */
const EXACT_NUMBER_LIMIT = 10n ** 15n;
const paiseText = (paise: bigint) => {
  const abs = paise < 0n ? -paise : paise;
  return `${paise < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
};
const money = (paise: bigint, bold = false): Cell => {
  const fontWeight = bold ? ('bold' as const) : undefined;
  if ((paise < 0n ? -paise : paise) >= EXACT_NUMBER_LIMIT) return { value: paiseText(paise), type: String, fontWeight, align: 'right' };
  return { value: paiseToRupeesNumber(paise), type: Number, format: INR_FORMAT, fontWeight };
};
const text = (v: string | null | undefined, bold = false): Cell => (v ? { value: v, type: String, fontWeight: bold ? 'bold' : undefined } : null);

/** Builds the .xlsx bytes for a customer's grouped loans table. */
export async function buildLoansWorkbook(input: {
  cid: string; customerName: string; today: string; loans: readonly CustomerLoanRow[]; labels: LoansExportLabels;
}): Promise<Uint8Array> {
  const { labels: L } = input;
  const c = L.columns;
  const header: Row = [
    c.number, c.sno, c.type, c.concern, c.subHead, c.status, c.loanDate, c.roi, c.principal, c.pendingPrincipal, c.pendingInterest,
    c.totalDue, c.asOf, c.monthsDue, c.lastPaidDate, c.lastPaidAmount, c.vehicle, c.followBy, c.support,
  ].map((h) => ({ value: h, type: String, fontWeight: 'bold' as const }));
  const width = header.length;
  const blank = (n: number): Cell[] => Array.from({ length: n }, () => null);
  const totalsRow = (label: string, s: LoanGroupSubtotal): Row => [
    text(label, true), ...blank(7), money(s.principalPaise, true), money(s.pendingPrincipalPaise, true), money(s.pendingInterestPaise, true),
    money(s.totalPaise, true), ...blank(width - 12),
  ];

  const rows: Row[] = [
    [text(L.title(input.cid, input.customerName), true), ...blank(width - 1)],
    [text(L.generatedOn(input.today)), ...blank(width - 1)],
    blank(width),
    header,
  ];
  const groups = groupLoansByType(input.loans);
  let n = 0;
  for (const g of groups) {
    rows.push([text(L.types[g.type], true), ...blank(width - 1)]);
    for (const l of g.loans) {
      const b = l.balance;
      rows.push([
        { value: ++n, type: Number }, text(l.legacySno), text(L.types[l.type]), text(l.concernCode), text(l.subHead), text(L.statuses[l.status]),
        text(l.loanDate), l.roiBpsPerMonth === null ? null : { value: l.roiBpsPerMonth / 100, type: Number, format: '0.00' },
        money(l.principalPaise),
        ...(l.balanceUnreadable ? [text(L.balanceUnreadable, true), null, null] : [money(b.principalPaise), money(interestDueOf(b)), money(b.totalPaise)]),
        text(b.asOf),
        b.monthsDue === null ? null : { value: b.monthsDue, type: Number }, text(b.lastPaidDate),
        b.lastPaidPaise === null ? null : money(b.lastPaidPaise),
        text([l.vehicleNo, l.vehicleName].filter(Boolean).join(' ') || null), text(l.followByName), text(l.supportName),
      ]);
    }
    rows.push(totalsRow(L.subtotal(L.types[g.type]), g.subtotal));
  }
  rows.push(totalsRow(L.grandTotal, grandTotalOf(groups)));

  // Loaded on first use, so importing @mmgc/customers never pulls the Excel writer (node:stream) into other bundles.
  const { default: writeXlsxFile } = await import('write-excel-file/node');
  const buffer = await writeXlsxFile(rows, {
    sheet: L.sheetName.slice(0, 31),
    columns: COLUMN_WIDTHS.map((w) => ({ width: w })),
    stickyRowsCount: 4,
  }).toBuffer();
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

/**
 * F4 export (loans.view, branch-scoped via the customer). Audited 'customer.loansExported' (count only, no amounts or
 * personal data). The filename carries only the CID and the date.
 */
export async function exportCustomerLoans(
  db: DbOrTx, actor: Actor, customerId: string, labels: LoansExportLabels, opts: { today?: string } = {},
): Promise<{ filename: string; bytes: Uint8Array }> {
  const ref = await getCustomerRef(db, actor, customerId, 'loans.view');
  const today = opts.today ?? todayIST();
  const [loanRows, [cust]] = await Promise.all([
    listCustomerLoans(db, actor, ref.id),
    db.select({ name: customers.fullName }).from(customers).where(eq(customers.id, ref.id)),
  ]);
  const bytes = await buildLoansWorkbook({ cid: ref.cid, customerName: cust?.name ?? '', today, loans: loanRows, labels });
  await recordAudit(db, {
    actorStaffId: actor.staffId, action: 'customer.loansExported', entityType: 'customer', entityId: ref.id, after: { loans: loanRows.length }, ip: actor.ip,
  });
  return { filename: `loans-${ref.cid}-${today}.xlsx`, bytes };
}
