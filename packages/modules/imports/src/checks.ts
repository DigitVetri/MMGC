/**
 * The import rule engine (pure, local — no AI, no database). It reads every row of the mapped sheets, classifies it
 * (loan row / subtotal row / skipped), normalises each value, and announces everything it could not take as written.
 * Nothing is guessed silently: every fallback is stated in an issue message.
 */
import { LOAN_TYPES, NAME_MATCH_THRESHOLD, formatINR, nameSimilarity, normaliseName, type LoanType } from '@mmgc/domain';
import {
  cleanText, loanTypeFromSheetName, loanTypeFromSubHead, looksSensitive, parseAadhaarCell, parseCidCell, parseDateCell,
  parseLastPaidCell, parseLoanTypeCell, parseMoneyCell, parseMonthsCell, parsePanCell, parsePhonesCell, parseRoiCell, splitSubHead,
  type Cell, type MoneyResult,
} from './cells';
import { scrubText } from '@mmgc/platform';
import { forEachDataRow, type DataRow, type SheetLayout, type WorkbookScan } from './detect';
import { ISSUE_CODES, quoteValue, type IssueCode, type IssueScope } from './issue-codes';
import type { FileKind } from './reader';
import { SENSITIVE_IMPORT_FIELDS, type ColumnMapping, type ImportTargetField, type ImportTotals } from './types';

export interface MappingOptions {
  /** Balances as-of date for rows without an as-of column (YYYY-MM-DD). */
  asOfDate: string | null;
  /** Branch code for customers without a branch column/value. */
  defaultBranchCode: string | null;
  /** Concern code used when a row's concern cannot be told (chosen by a person, never assumed). */
  defaultConcernCode: string | null;
  /** Loan type used when a row has none and the sheet name / loan number does not say (chosen by a person). */
  defaultLoanType: LoanType | null;
}

/** What import_batches.mapping holds once a person confirmed it. */
export interface StoredMapping {
  columns: ColumnMapping;
  options: MappingOptions;
}

export interface CheckContext {
  batchId: string;
  /** Today in IST (YYYY-MM-DD). */
  today: string;
  concerns: { code: string; name: string }[];
  branches: { code: string; name: string }[];
  staff: { id: string; name: string }[];
  aliases: { aliasNormalised: string; staffId: string }[];
  existingCids: Set<string>;
  /** loanKey(concernCode, subHead) of loans already in the database. */
  existingLoanKeys: Set<string>;
  /** lookup hash -> CID of Aadhaar numbers already in the vault. */
  existingAadhaarHashes: Map<string, string>;
  /** lookup hash -> CID of PAN numbers already in the vault (I2). */
  existingPanHashes: Map<string, string>;
  /** lookup hash -> CID of mobile numbers already on a customer (I2). */
  existingPhoneHashes: Map<string, string>;
  hashAadhaar: (value: string) => string;
  hashPan: (value: string) => string;
  hashPhone: (tenDigitMobile: string) => string;
  /** Mobiles kept per customer (MD setting customers.limits.phonesPerCustomer). */
  maxPhones: number;
  /** Seals one sensitive cell for import_rows (bound to the batch, row and field). */
  /** rowIndex is batch-global (unique across every sheet of the batch), never the sheet row number. */
  encryptCell: (value: string, rowIndex: number, field: ImportTargetField) => string;
  /** Excel 1904 date system (Mac workbooks); defaults to the workbook's own flag. */
  date1904?: boolean;
}

export interface IssueSuggestion {
  scope: IssueScope;
  canAccept: boolean;
  canExclude: boolean;
  fix: string;
  cid?: string;
  staffName?: string;
  staffNameNormalised?: string;
  candidates?: { staffId: string; name: string; score: number }[];
  rows?: number;
  /** Loan rows a subtotal was compared with (what accepting a difference imports). */
  loanRows?: number[];
  /** *_ALREADY_REGISTERED: the CID that held the number when the checks ran (m5: accepting covers that customer only). */
  existingCid?: string;
}

export interface IssueOut {
  severity: (typeof ISSUE_CODES)[IssueCode]['severity'];
  code: IssueCode;
  sheet: string | null;
  rowNumber: number | null;
  column: string | null;
  message: string;
  suggestion: IssueSuggestion;
}

/** One loan row, normalised (paise as strings, as stored in import_rows.normalised). */
export interface NormalisedLoan {
  rowIndex: number;
  cid: string | null;
  sno: string | null;
  customerName: string | null;
  nickname: string | null;
  aadhaarName: string | null;
  aadhaarEnc: string | null;
  aadhaarHash: string | null;
  aadhaarLast4: string | null;
  panEnc: string | null;
  panLast4: string | null;
  phones: string[];
  dob: string | null;
  address: string | null;
  branchCode: string | null;
  concernCode: string | null;
  loanType: LoanType | null;
  subHead: string | null;
  subHeadAsWritten: string | null;
  vehicleNo: string | null;
  vehicleName: string | null;
  principalPaise: string | null;
  pendingPrincipalPaise: string | null;
  pendingInterestPaise: string | null;
  interestOrEmiPaise: string | null;
  closingPaise: string | null;
  dueNowPaise: string | null;
  roiBps: number | null;
  loanDate: string | null;
  billDate: string | null;
  monthsDue: number | null;
  lastPaidDate: string | null;
  lastPaidPaise: string | null;
  asOfDate: string | null;
  followByName: string | null;
  supportName: string | null;
  ltv: string | null;
  remarks: string | null;
}

export interface SubtotalData {
  rowIndex: number;
  subtotal: true;
  scope: 'CUSTOMER' | 'SHEET';
  cid: string | null;
  values: Partial<Record<SubtotalField, string>>;
}

export interface RowOut {
  sheet: string;
  rowNumber: number;
  rowIndex: number;
  kind: 'DATA' | 'SUBTOTAL' | 'IGNORED';
  raw: Record<string, string>;
  normalised: NormalisedLoan | null;
  subtotal: SubtotalData | null;
  cid: string | null;
  subHead: string | null;
}

export interface SubtotalCheck {
  sheet: string;
  rowNumber: number;
  /** null for a grand total row (checked against the whole sheet). */
  cid: string | null;
  field: SubtotalField;
  column: string;
  sheetPaise: bigint;
  computedPaise: bigint;
}

export interface CheckOutput {
  rows: RowOut[];
  issues: IssueOut[];
  totals: ImportTotals;
  subtotalChecks: SubtotalCheck[];
}

const SUBTOTAL_FIELDS = ['principal', 'pendingPrincipal', 'pendingInterest', 'interestOrEmi', 'closingAmount', 'dueNow'] as const;
type SubtotalField = (typeof SUBTOTAL_FIELDS)[number];
const REQUIRED_FIELDS: { field: ImportTargetField; label: string }[] = [
  { field: 'cid', label: 'the customer id (CID)' },
  { field: 'customerName', label: 'the customer name' },
  { field: 'subHead', label: 'the loan number (sub head)' },
  { field: 'pendingPrincipal', label: 'the pending principal' },
];
const TOTAL_RE = /^\s*(sub[\s-]*total|total|grand[\s-]*total|cust(omer)?\s*total|net\s*total|overall\s*total)\b/i;
const GRAND_RE = /grand|overall|net\s*total/i;
const SUM_FORMULA_RE = /^\s*=?\s*(SUM|SUBTOTAL)\s*\(/i;
/** 6% a month: above this the figure looks like a yearly rate. */
const ROI_HIGH_BPS = 600;
/** Phones saved per customer (the rest are announced). */
const EARLIEST_PLAUSIBLE = '1950-01-01';
const ageOn = (dob: string, today: string) => {
  const [y, m, d] = dob.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number];
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
};

/** Duplicate detection key: concern + loan number in capitals without spaces ("GRC 5970" = "grc5970"). */
export const loanKey = (concernCode: string, subHead: string) => `${concernCode.toUpperCase()}|${subHead.toUpperCase().replace(/\s+/g, '')}`;

const filled = (c: Cell | undefined): c is Cell => !!c && c.text.trim() !== '';
/** Free text kept on the loan/customer: any Aadhaar or PAN written inside it is scrubbed. */
const freeText = (c: Cell | undefined) => {
  const t = cleanText(c);
  return t === null ? null : scrubText(t);
};
/** A copy of a merged cell from a row above (not the cell where the value was typed). */
const isVerticalCopy = (c: Cell | undefined, row: number) => !!c?.merge && !c.merge.origin && c.merge.vertical && c.merge.firstRow < row;
/** Any copy of a merged cell (not the cell where the value was typed). */
const isMergeCopy = (c: Cell | undefined) => !!c?.merge && !c.merge.origin;
const sameName = (a: string, b: string | null) => !b || normaliseName(a) === normaliseName(b) || nameSimilarity(a, b) >= NAME_MATCH_THRESHOLD;
const rowsList = (rows: number[]) => (rows.length <= 5 ? rows.join(', ') : `${rows.slice(0, 5).join(', ')} and ${rows.length - 5} more`);

interface LoanAccum { rowNumber: number; cid: string; money: Partial<Record<SubtotalField, bigint>>; covered: boolean }
interface Block { cid: string | null; name: string | null; rows: LoanAccum[] }

interface SheetState {
  layout: SheetLayout;
  mapping: Record<string, ImportTargetField | null>;
  fieldIdx: Map<ImportTargetField, number>;
  block: Block | null;
  sheetSum: Record<SubtotalField, bigint>;
  hadCustomerSubtotal: boolean;
  inferred: { typeFromSheet: number; typeFromSubHead: number; typeDefault: number; concernFromSubHead: number; concernDefault: number };
}

interface CustomerAccum {
  cid: string;
  sheet: string;
  firstRow: number;
  rows: { sheet: string; rowNumber: number }[];
  names: { v: string; row: number }[];
  aadhaars: { hash: string; row: number }[];
  pans: { v: string; row: number }[];
  dobs: { v: string; row: number }[];
  branches: { v: string; row: number }[];
  loans: LoanAccum[];
  phones: string[];
  statedPaise: bigint;
  headers: Partial<Record<ImportTargetField, string>>;
}

interface UnknownStaff { name: string; norm: string; column: string; sheet: string; row: number; rows: number }

class Engine {
  readonly rows: RowOut[] = [];
  readonly issues: IssueOut[] = [];
  readonly checks: SubtotalCheck[] = [];
  private rowIndex = 0;
  private readonly customers = new Map<string, CustomerAccum>();
  private readonly loanKeys = new Map<string, { sheet: string; row: number }>();
  private readonly unknownStaff = new Map<string, UnknownStaff>();
  private readonly staffByNorm = new Map<string, string>();
  private readonly concernByKey = new Map<string, string>();
  private readonly branchByKey = new Map<string, string>();
  private missingAsOf = 0;
  private readonly date1904: boolean;
  private readonly totals: ImportTotals = {
    customers: 0,
    loans: 0,
    byType: Object.fromEntries(LOAN_TYPES.map((t) => [t, { loans: 0, principalPaise: 0n, pendingPrincipalPaise: 0n, pendingInterestPaise: 0n }])) as ImportTotals['byType'],
    perCustomerPaise: {},
  };

  constructor(private readonly ctx: CheckContext, private readonly options: MappingOptions, date1904 = false) {
    this.date1904 = ctx.date1904 ?? date1904;
    for (const s of ctx.staff) this.staffByNorm.set(normaliseName(s.name), s.id);
    for (const a of ctx.aliases) this.staffByNorm.set(a.aliasNormalised, a.staffId);
    for (const c of ctx.concerns) {
      this.concernByKey.set(c.code.toUpperCase(), c.code);
      this.concernByKey.set(c.name.toUpperCase(), c.code);
    }
    for (const b of ctx.branches) {
      this.branchByKey.set(b.code.toUpperCase(), b.code);
      this.branchByKey.set(b.name.toUpperCase(), b.code);
    }
  }

  issue(
    code: IssueCode, at: { sheet?: string | null; row?: number | null; column?: string | null; cid?: string }, message: string,
    extra: Partial<IssueSuggestion> = {}, severity?: IssueOut['severity'],
  ) {
    const info = ISSUE_CODES[code];
    this.issues.push({
      severity: severity ?? info.severity, code, sheet: at.sheet ?? null, rowNumber: at.row ?? null, column: at.column ?? null, message,
      suggestion: { scope: info.scope, canAccept: info.canAccept, canExclude: info.canExclude, fix: info.fix, ...(at.cid ? { cid: at.cid } : {}), ...extra },
    });
  }

  // ------------------------------------------------------------ sheets

  beginSheet(layout: SheetLayout, mapping: Record<string, ImportTargetField | null>): SheetState {
    const fieldIdx = new Map<ImportTargetField, number>();
    layout.headers.forEach((h, i) => {
      const f = mapping[h];
      if (f) fieldIdx.set(f, i);
      else this.issue('UNMAPPED_COLUMN', { sheet: layout.sheet, column: h }, `Column "${h}" on sheet "${layout.sheet}" is not imported.`);
    });
    for (const r of REQUIRED_FIELDS) {
      if (!fieldIdx.has(r.field)) this.issue('MISSING_REQUIRED_COLUMN', { sheet: layout.sheet }, `Sheet "${layout.sheet}" has no column mapped to ${r.label}.`);
    }
    if (!fieldIdx.has('principal')) this.issue('MISSING_COLUMN', { sheet: layout.sheet }, `Sheet "${layout.sheet}" has no principal column: the pending principal is recorded as each loan's original principal.`);
    if (!fieldIdx.has('pendingInterest')) this.issue('MISSING_COLUMN', { sheet: layout.sheet }, `Sheet "${layout.sheet}" has no pending interest column: every loan is imported with ₹0 pending interest.`);
    if (!fieldIdx.has('branch')) {
      this.issue('INFERRED_VALUES', { sheet: layout.sheet }, this.options.defaultBranchCode
        ? `Sheet "${layout.sheet}" has no branch column: its customers are placed in branch ${this.options.defaultBranchCode}.`
        : `Sheet "${layout.sheet}" has no branch column: its customers are placed in the importing person's branch.`);
    }
    return {
      layout, mapping, fieldIdx, block: null, hadCustomerSubtotal: false,
      sheetSum: Object.fromEntries(SUBTOTAL_FIELDS.map((f) => [f, 0n])) as Record<SubtotalField, bigint>,
      inferred: { typeFromSheet: 0, typeFromSubHead: 0, typeDefault: 0, concernFromSubHead: 0, concernDefault: 0 },
    };
  }

  endSheet(st: SheetState) {
    const s = st.layout.sheet;
    const i = st.inferred;
    const sheetType = loanTypeFromSheetName(s);
    if (i.typeFromSheet) this.issue('INFERRED_VALUES', { sheet: s }, `${i.typeFromSheet} row(s) on sheet "${s}" have no loan type; ${sheetType} is taken from the sheet name.`);
    if (i.typeFromSubHead) this.issue('INFERRED_VALUES', { sheet: s }, `${i.typeFromSubHead} row(s) on sheet "${s}" have no loan type; it is taken from the loan number (BIKE…, CAR…).`);
    if (i.typeDefault) this.issue('INFERRED_VALUES', { sheet: s }, `${i.typeDefault} row(s) on sheet "${s}" have no loan type; the default chosen at mapping (${this.options.defaultLoanType}) is used.`);
    if (i.concernFromSubHead) this.issue('INFERRED_VALUES', { sheet: s }, `${i.concernFromSubHead} row(s) on sheet "${s}" have no concern column value; the concern is taken from the loan number prefix (e.g. GRC 5970 → GRC).`);
    if (i.concernDefault) this.issue('INFERRED_VALUES', { sheet: s }, `${i.concernDefault} row(s) on sheet "${s}" use the default concern chosen at mapping (${this.options.defaultConcernCode}).`);
  }

  private cell(st: SheetState, r: DataRow, f: ImportTargetField): Cell | undefined {
    const i = st.fieldIdx.get(f);
    return i === undefined ? undefined : r.cells[i];
  }

  private header(st: SheetState, f: ImportTargetField): string {
    const i = st.fieldIdx.get(f);
    return i === undefined ? f : st.layout.headers[i]!;
  }

  private buildRaw(st: SheetState, r: DataRow, rowIndex: number): Record<string, string> {
    const raw: Record<string, string> = {};
    st.layout.headers.forEach((h, i) => {
      const c = r.cells[i];
      if (!filled(c)) return;
      const text = c.text.trim();
      const field = st.mapping[h] ?? null;
      // Sealed when the column is mapped to Aadhaar/PAN, or when the value looks like one wherever it appears.
      const sealAs: ImportTargetField | null = field !== null && SENSITIVE_IMPORT_FIELDS.includes(field)
        ? field : looksSensitive(text) ?? (scrubText(text) !== text ? 'aadhaar' : null);
      raw[h] = sealAs ? this.ctx.encryptCell(text, rowIndex, sealAs) : text;
    });
    return raw;
  }

  // ------------------------------------------------------------ rows

  row(st: SheetState, r: DataRow) {
    const rowIndex = ++this.rowIndex;
    const sheet = st.layout.sheet;
    const at = { sheet, row: r.rowNumber };
    const raw = this.buildRaw(st, r, rowIndex);
    const base = { sheet, rowNumber: r.rowNumber, rowIndex, raw, normalised: null, subtotal: null, cid: null, subHead: null };
    if (r.repeatedHeader) {
      this.rows.push({ ...base, kind: 'IGNORED' });
      this.issue('REPEATED_HEADER', at, 'The header row appears again here; it is skipped.');
      return;
    }
    const get = (f: ImportTargetField) => this.cell(st, r, f);
    // Any copy of a merged cell (vertical, horizontal or 2-D) is empty for amounts: the amount counts once, at its origin.
    const moneyCell = (f: ImportTargetField) => {
      const c = get(f);
      return isMergeCopy(c) ? undefined : c;
    };
    const ownContent = r.cells.some((c) => filled(c) && !(c.merge && !c.merge.origin && c.merge.firstRow < r.rowNumber));
    const subHeadWritten = isVerticalCopy(get('subHead'), r.rowNumber) ? null : cleanText(get('subHead'));
    // "Total" / "Sub total" written in the Sub head column is a subtotal label, never a loan number.
    const subHeadIsLabel = !!subHeadWritten && TOTAL_RE.test(subHeadWritten);
    const subHeadText = subHeadIsLabel ? null : subHeadWritten;
    const sno = cleanText(get('sno'));
    const typeText = cleanText(get('loanType'));
    const cidRes = parseCidCell(get('cid'));
    const nameText = cleanText(get('customerName'));
    const money = new Map<SubtotalField, MoneyResult>();
    for (const f of SUBTOTAL_FIELDS) money.set(f, parseMoneyCell(moneyCell(f)));
    const hasMoney = [...money.values()].some((m) => m.status === 'ok');
    const label = (subHeadIsLabel ? get('subHead') : undefined) ?? r.cells.find((c) => filled(c) && c.kind === 'string' && TOTAL_RE.test(c.text));
    const sumFormula = SUBTOTAL_FIELDS.some((f) => SUM_FORMULA_RE.test(moneyCell(f)?.formula ?? ''));
    const cidOk = cidRes.status === 'ok' ? cidRes.cid : null;
    if (!subHeadText && (label || sumFormula)) {
      if (hasMoney) this.subtotal(st, r, rowIndex, raw, money, label, cidOk, null);
      else {
        this.rows.push({ ...base, kind: 'IGNORED' });
        this.issue('ROW_SKIPPED', at, 'This total row has no amounts; it is not imported and nothing is checked against it.');
      }
      return;
    }
    const block = st.block;
    const blockCid = cidOk ?? block?.cid ?? null;
    const blockLoans = (block?.rows ?? []).filter((l) => blockCid === null || l.cid === blockCid);
    const implicitShape = hasMoney && !subHeadText && !sno && !typeText && blockLoans.length > 0
      && (cidRes.status === 'empty' || cidOk === block?.cid) && (!nameText || sameName(nameText, block?.name ?? null));
    if (implicitShape) {
      // Only when it adds up to the loans above, or when S.No / Type are mapped (and empty here); otherwise it is a
      // loan row without a loan number (MISSING_SUB_HEAD below).
      // "Adds up" = every filled amount equals the sum of the loans above, at least one of them is non-zero
      // (₹0 = ₹0, e.g. a "-" due-now, proves nothing), and the pending principal, when filled, is non-zero.
      const sumOf = (f: SubtotalField) => blockLoans.reduce((a, l) => a + (l.money[f] ?? 0n), 0n);
      const filledAmounts = SUBTOTAL_FIELDS.flatMap((f) => {
        const m = money.get(f)!;
        return m.status === 'ok' ? [{ f, paise: m.paise }] : [];
      });
      const pp = filledAmounts.find((x) => x.f === 'pendingPrincipal');
      const addsUp = filledAmounts.some((x) => x.paise !== 0n) && filledAmounts.every((x) => x.paise === sumOf(x.f)) && (!pp || pp.paise !== 0n);
      const structural = st.fieldIdx.has('sno') || st.fieldIdx.has('loanType');
      if (addsUp || structural) {
        this.subtotal(st, r, rowIndex, raw, money, undefined, cidOk, addsUp ? 'ADDS_UP' : 'STRUCTURE');
        return;
      }
    }
    if (!ownContent || (!subHeadText && cidRes.status === 'empty' && !hasMoney)) {
      this.rows.push({ ...base, kind: 'IGNORED' });
      if (ownContent) this.issue('ROW_SKIPPED', at, 'This row has no CID, loan number or amounts (a title or note?); it is not imported. A customer without a loan is registered on the Customers page.');
      return;
    }
    this.data(st, r, rowIndex, raw, money);
  }

  private subtotal(
    st: SheetState, r: DataRow, rowIndex: number, raw: Record<string, string>, money: Map<SubtotalField, MoneyResult>, label: Cell | undefined,
    cid: string | null, implicit: 'ADDS_UP' | 'STRUCTURE' | null,
  ) {
    const sheet = st.layout.sheet;
    const at = { sheet, row: r.rowNumber };
    const block = st.block;
    const values: Partial<Record<SubtotalField, bigint>> = {};
    for (const f of SUBTOTAL_FIELDS) {
      const m = money.get(f)!;
      if (m.status === 'ok') {
        values[f] = m.paise;
        if (m.rounded) this.issue('AMOUNT_ROUNDED', { ...at, column: this.header(st, f) }, `The subtotal ${this.header(st, f)} had more than two decimals and was rounded to ${formatINR(m.paise)} before it was checked.`);
      }
      else if (m.status === 'bad') this.issue('SUBTOTAL_UNREADABLE', { ...at, column: this.header(st, f) }, `The subtotal ${this.header(st, f)} ${quoteValue(this.cell(st, r, f)?.text ?? '')} is not an amount; it is not checked.`);
    }
    const blockSum = (f: SubtotalField, forCid: string | null) =>
      (block?.rows ?? []).filter((l) => forCid === null || l.cid === forCid).reduce((a, l) => a + (l.money[f] ?? 0n), 0n);
    let grand = !!label && GRAND_RE.test(label.text);
    if (label && !grand && (!block || block.rows.length === 0)) grand = true;
    if (label && !grand && !st.hadCustomerSubtotal && cid === null) {
      const set = Object.entries(values) as [SubtotalField, bigint][];
      const equalsSheet = set.every(([f, v]) => v === st.sheetSum[f]);
      const equalsBlock = set.every(([f, v]) => v === blockSum(f, block?.cid ?? null));
      if (equalsSheet && !equalsBlock) grand = true;
    }
    const forCid = grand ? null : cid ?? block?.cid ?? null;
    const summed = (block?.rows ?? []).filter((l) => forCid === null || l.cid === forCid).map((l) => l.rowNumber);
    const rowsText = summed.length ? `row${summed.length === 1 ? '' : 's'} ${rowsList(summed)}` : 'no loan rows';
    if (implicit && forCid) {
      this.issue('IMPLICIT_SUBTOTAL', { ...at, cid: forCid }, `This row has amounts but no loan number${implicit === 'STRUCTURE' ? ', S.No or type' : ''}, so it looks like the subtotal of ${forCid} (${rowsText})${implicit === 'ADDS_UP' ? ', because it adds up to them' : ''}. Confirm it is a subtotal; if it is a loan, add its loan number and upload again.`);
    }
    for (const [f, v] of Object.entries(values) as [SubtotalField, bigint][]) {
      const computed = grand ? st.sheetSum[f] : blockSum(f, forCid);
      const column = this.header(st, f);
      this.checks.push({ sheet, rowNumber: r.rowNumber, cid: forCid, field: f, column, sheetPaise: v, computedPaise: computed });
      if (v === computed) continue;
      const diff = v > computed ? v - computed : computed - v;
      if (grand) {
        this.issue('SHEET_TOTAL_MISMATCH', { ...at, column }, `Grand total ${column} is ${formatINR(v)} but the loan rows on sheet "${sheet}" add up to ${formatINR(computed)} (difference ${formatINR(diff)}).`);
      } else {
        // Accepting imports exactly the loan rows named here; an inferred subtotal might itself be a loan, so it cannot be accepted.
        const mayBeLoan = implicit !== null;
        this.issue('SUBTOTAL_MISMATCH', { ...at, column, cid: forCid ?? undefined },
          `Subtotal for ${forCid ?? 'the customer above'}: ${column} is ${formatINR(v)} but the loan ${rowsText} add up to ${formatINR(computed)} (difference ${formatINR(diff)}). Accepting imports exactly those loan rows.${mayBeLoan ? ` Row ${r.rowNumber} has no loan number, so it was taken as a subtotal — if it is a loan, add its loan number and upload again.` : ''}`,
          { rows: summed.length, loanRows: summed, ...(mayBeLoan ? { canAccept: false, fix: 'Add the loan number if this row is a loan, or correct the subtotal, then upload again.' } : {}) });
      }
    }
    if (!grand && forCid) {
      const c = this.customers.get(forCid);
      if (c) {
        const pp = values.pendingPrincipal ?? blockSum('pendingPrincipal', forCid);
        const pi = values.pendingInterest ?? blockSum('pendingInterest', forCid);
        c.statedPaise += pp + pi;
        for (const l of block?.rows ?? []) if (l.cid === forCid) l.covered = true;
      }
      st.hadCustomerSubtotal = true;
    }
    st.block = null;
    const stored: Partial<Record<SubtotalField, string>> = {};
    for (const [f, v] of Object.entries(values) as [SubtotalField, bigint][]) stored[f] = v.toString();
    this.rows.push({
      sheet, rowNumber: r.rowNumber, rowIndex, kind: 'SUBTOTAL', raw, normalised: null,
      subtotal: { rowIndex, subtotal: true, scope: grand ? 'SHEET' : 'CUSTOMER', cid: forCid, values: stored }, cid: forCid, subHead: null,
    });
  }

  private money(
    st: SheetState, r: DataRow, f: ImportTargetField, opts: { required?: boolean; nonNegative?: boolean; negativeDropped?: boolean } = {},
  ): bigint | null | 'bad' {
    const c = this.cell(st, r, f);
    const column = this.header(st, f);
    const at = { sheet: st.layout.sheet, row: r.rowNumber, column };
    if (isMergeCopy(c)) return null;
    if (c?.uncalculated) {
      this.issue('FORMULA_NOT_CALCULATED', at, `${column} is a formula whose result was never saved in the file, so its value is unknown (left empty). Open the file in Excel, save it, and upload it again.`);
      return null;
    }
    if (c?.merge?.origin) {
      const across = c.merge.lastCol > c.merge.firstCol;
      const where = c.merge.vertical && across ? `over rows ${c.merge.firstRow}–${c.merge.lastRow} and several columns`
        : c.merge.vertical ? `over rows ${c.merge.firstRow}–${c.merge.lastRow}` : 'across several columns on this row';
      this.issue('MERGED_AMOUNT', at, `${column} is merged ${where}; it is counted once, here, and the other merged cells are taken as empty.`);
    }
    const m = parseMoneyCell(c);
    if (m.status === 'empty') return null;
    if (m.status === 'bad') {
      // A required amount blocks the row; an informational one (closing, due now …) is left empty with a warning.
      if (opts.required) this.issue('BAD_AMOUNT', at, `${column} ${quoteValue(c?.text ?? '')} is not an amount.`);
      else this.issue('BAD_AMOUNT', at, `${column} ${quoteValue(c?.text ?? '')} is not an amount; it is left empty.`, { canAccept: true }, 'WARNING');
      return 'bad';
    }
    if (m.rounded) this.issue('AMOUNT_ROUNDED', at, `${column} had more than two decimals and was rounded to ${formatINR(m.paise)}.`);
    if (m.paise < 0n && opts.nonNegative) {
      this.issue('NEGATIVE_AMOUNT', at, `${column} is negative (${formatINR(m.paise)}).`);
      return 'bad';
    }
    if (m.paise < 0n) {
      // Informational amounts: announced, never silently taken.
      this.issue('NEGATIVE_AMOUNT', at, opts.negativeDropped
        ? `${column} is negative (${formatINR(m.paise)}); it is left empty.`
        : `${column} is negative (${formatINR(m.paise)}); it is kept as written in the loan's sheet details.`, { canAccept: true }, 'WARNING');
      if (opts.negativeDropped) return null;
    }
    return m.paise;
  }

  private date(st: SheetState, r: DataRow, f: ImportTargetField, opts: { future?: boolean; personal?: boolean; notAfter?: string | null } = {}): string | null {
    const c = this.cell(st, r, f);
    const column = this.header(st, f);
    const at = { sheet: st.layout.sheet, row: r.rowNumber, column };
    const d = parseDateCell(c, this.ctx.today, this.date1904);
    if (d.status === 'empty') return null;
    if (d.status === 'bad') {
      const shown = opts.personal ? '' : ` ${quoteValue(c?.text ?? '')}`;
      this.issue('BAD_DATE', at, `${column}${shown} is not a date${d.monthDayOrder ? ' (it looks like month/day order — write day-month-year)' : ''}; it is left empty.`);
      return null;
    }
    if (opts.future !== false && d.iso > this.ctx.today) {
      this.issue('FUTURE_DATE', at, opts.personal ? `${column} is in the future.` : `${column} ${d.iso} is in the future.`);
    } else if (opts.notAfter && d.iso > opts.notAfter) {
      this.issue('FUTURE_DATE', at, `${column} ${d.iso} is after the balance date ${opts.notAfter}.`);
    }
    if (opts.personal) {
      // Date of birth: an age under 18 or over 100 is almost always a typing mistake (the value is not repeated here).
      const age = ageOn(d.iso, this.ctx.today);
      if (age < 18 || age > 100) this.issue('IMPLAUSIBLE_DATE', at, `${column} gives an age of ${age < 0 ? 0 : age}; check it in the sheet.`);
    } else if (d.iso < EARLIEST_PLAUSIBLE) {
      this.issue('IMPLAUSIBLE_DATE', at, `${column} ${d.iso} is before 1950; check it in the sheet.`);
    }
    return d.iso;
  }

  private resolveStaff(st: SheetState, r: DataRow, f: 'followBy' | 'support'): string | null {
    const name = cleanText(this.cell(st, r, f));
    if (!name) return null;
    const norm = normaliseName(name);
    if (norm === '' || this.staffByNorm.has(norm)) return name;
    const u = this.unknownStaff.get(norm);
    if (u) u.rows++;
    else this.unknownStaff.set(norm, { name, norm, column: this.header(st, f), sheet: st.layout.sheet, row: r.rowNumber, rows: 1 });
    return name;
  }

  private data(st: SheetState, r: DataRow, rowIndex: number, raw: Record<string, string>, _money: Map<SubtotalField, MoneyResult>) {
    const sheet = st.layout.sheet;
    const at = { sheet, row: r.rowNumber };
    const get = (f: ImportTargetField) => this.cell(st, r, f);
    const col = (f: ImportTargetField) => ({ ...at, column: this.header(st, f) });
    const nameText = cleanText(get('customerName'));

    // Customer id
    let cid: string | null = null;
    const cidRes = parseCidCell(get('cid'));
    const subHeadRaw = isVerticalCopy(get('subHead'), r.rowNumber) ? null : cleanText(get('subHead'));
    if (cidRes.status === 'ok') {
      cid = cidRes.cid;
      if (cidRes.reformatted) this.issue('CID_REFORMATTED', col('cid'), `CID ${quoteValue(get('cid')!.text)} is written as ${cid}.`);
    } else if (cidRes.status === 'bad') {
      this.issue('BAD_CID', col('cid'), `CID ${quoteValue(get('cid')!.text)} is not a customer id like CID0187.`);
    } else if (st.block?.cid && subHeadRaw && (!nameText || sameName(nameText, st.block.name))) {
      cid = st.block.cid;
      this.issue('CID_CARRIED_DOWN', col('cid'), `No CID on this row; ${cid} from the row above is used.`);
    } else if (st.fieldIdx.has('cid')) {
      this.issue('MISSING_CID', col('cid'), 'This loan row has no CID.');
    }
    if (cid && (!st.block || st.block.cid !== cid)) st.block = { cid, name: nameText, rows: [] };
    if (st.block && !st.block.name && nameText) st.block.name = nameText;

    // Loan number, vehicle
    let subHead: string | null = null;
    let vehicleFromSubHead: string | null = null;
    if (subHeadRaw) {
      const split = splitSubHead(subHeadRaw);
      subHead = split.subHead;
      vehicleFromSubHead = split.vehicleNo;
    } else if (st.fieldIdx.has('subHead')) {
      this.issue('MISSING_SUB_HEAD', col('subHead'), 'This loan row has no loan number (sub head).');
    }

    // Concern
    let concernCode: string | null = null;
    const concernText = cleanText(get('concern'));
    if (concernText) {
      concernCode = this.concernByKey.get(concernText.toUpperCase()) ?? null;
      if (!concernCode) this.issue('UNKNOWN_CONCERN', col('concern'), `Concern ${quoteValue(concernText)} is not set up.`);
    } else if (subHead) {
      const prefix = /^([A-Za-z]+)/.exec(subHead)?.[1]?.toUpperCase();
      concernCode = prefix ? this.concernByKey.get(prefix) ?? null : null;
      if (concernCode) st.inferred.concernFromSubHead++;
      else if (this.options.defaultConcernCode) {
        concernCode = this.options.defaultConcernCode;
        st.inferred.concernDefault++;
      } else this.issue('UNKNOWN_CONCERN', col('subHead'), `The concern (AP, GRC, MAX …) cannot be told from loan number ${subHead}, and no concern column or default concern is set.`);
    }

    // Loan type
    let loanType: LoanType | null = parseLoanTypeCell(get('loanType'));
    const typeText = cleanText(get('loanType'));
    if (typeText && !loanType) this.issue('UNKNOWN_LOAN_TYPE', col('loanType'), `Loan type ${quoteValue(typeText)} is not one of GOLD, UNSECURED, BIKE, CAR.`);
    else if (!typeText) {
      const fromSub = subHead ? loanTypeFromSubHead(subHead) : null;
      const fromSheet = loanTypeFromSheetName(sheet);
      if (fromSub) { loanType = fromSub; st.inferred.typeFromSubHead++; }
      else if (fromSheet) { loanType = fromSheet; st.inferred.typeFromSheet++; }
      else if (this.options.defaultLoanType) { loanType = this.options.defaultLoanType; st.inferred.typeDefault++; }
      else this.issue('MISSING_LOAN_TYPE', col('loanType'), 'This row has no loan type, and none can be taken from the sheet name or the loan number.');
    }

    // Amounts
    const pendingPrincipal = this.money(st, r, 'pendingPrincipal', { required: true, nonNegative: true });
    if (pendingPrincipal === null && st.fieldIdx.has('pendingPrincipal')) this.issue('MISSING_PENDING_PRINCIPAL', col('pendingPrincipal'), 'Pending principal is empty.');
    let principal = this.money(st, r, 'principal', { required: true, nonNegative: true });
    if (principal === null && typeof pendingPrincipal === 'bigint' && st.fieldIdx.has('principal')) {
      this.issue('MISSING_PRINCIPAL', col('principal'), `Principal is empty; the pending principal (${formatINR(pendingPrincipal)}) is recorded as the original principal.`);
    }
    if (principal === null && typeof pendingPrincipal === 'bigint') principal = pendingPrincipal;
    let pendingInterest = this.money(st, r, 'pendingInterest', { required: true, nonNegative: true });
    if (pendingInterest === null && st.fieldIdx.has('pendingInterest')) this.issue('EMPTY_PENDING_INTEREST', col('pendingInterest'), 'Pending interest is empty; ₹0 is recorded.');
    if (pendingInterest === null) pendingInterest = 0n;
    const interestOrEmi = this.money(st, r, 'interestOrEmi');
    const closing = this.money(st, r, 'closingAmount');
    const dueNow = this.money(st, r, 'dueNow');
    let lastPaidPaise = this.money(st, r, 'lastPaidAmount', { negativeDropped: true });

    // Rate, months
    let roiBps: number | null = null;
    const roi = parseRoiCell(get('roi'));
    if (roi.status === 'bad') this.issue('BAD_ROI', col('roi'), `ROI ${quoteValue(get('roi')!.text)} is not a rate; it is left empty.`);
    if (roi.status === 'ok') {
      roiBps = roi.bps;
      if (roi.rounded) this.issue('AMOUNT_ROUNDED', col('roi'), `ROI was rounded to ${(roi.bps / 100).toFixed(2)}% per month.`);
      if (roi.bps > ROI_HIGH_BPS) this.issue('ROI_HIGH', col('roi'), `ROI ${(roi.bps / 100).toFixed(2)}% per month is above 6% — is it a yearly rate?`);
      if (roi.bps > 0 && roi.bps < 100 && get('roi')!.kind !== 'percent') {
        this.issue('ROI_LOW', col('roi'), `ROI ${(roi.bps / 100).toFixed(2)}% per month is very low — if the sheet means ${roi.bps}%, write ${roi.bps} or ${roi.bps}%.`);
      }
    }
    let monthsDue: number | null = null;
    const months = parseMonthsCell(get('monthsDue'));
    if (months.status === 'bad') this.issue('BAD_MONTHS', col('monthsDue'), `Months ${quoteValue(get('monthsDue')!.text)} is not a whole number; it is left empty.`);
    if (months.status === 'ok') monthsDue = months.months;

    // Dates
    let asOfDate: string | null = this.options.asOfDate;
    const asOfCell = get('asOfDate');
    if (filled(asOfCell)) {
      const d = parseDateCell(asOfCell, this.ctx.today, this.date1904);
      if (d.status !== 'ok') {
        asOfDate = null;
        this.issue('BAD_AS_OF_DATE', col('asOfDate'), `${this.header(st, 'asOfDate')} ${quoteValue(asOfCell.text)} is not a date.`);
      } else if (d.iso > this.ctx.today) {
        asOfDate = null;
        this.issue('BAD_AS_OF_DATE', col('asOfDate'), `${this.header(st, 'asOfDate')} ${d.iso} is in the future.`);
      } else asOfDate = d.iso;
    } else if (!asOfDate) this.missingAsOf++;
    const loanDate = this.date(st, r, 'loanDate', { notAfter: asOfDate });
    const billDate = this.date(st, r, 'billDate', { future: false });
    let lastPaidDate = this.date(st, r, 'lastPaidDate', { notAfter: asOfDate });
    const lastPaidCell = get('lastPaid');
    if (filled(lastPaidCell)) {
      const lp = parseLastPaidCell(lastPaidCell, this.ctx.today, this.date1904);
      if (!lp.ok) this.issue('BAD_DATE', col('lastPaid'), `${this.header(st, 'lastPaid')} ${quoteValue(lastPaidCell.text)} could not be read as a date and amount; it is left empty.`);
      lastPaidDate ??= lp.date;
      if (lastPaidPaise === null || lastPaidPaise === 'bad') lastPaidPaise = lp.paise;
      if (lp.date && lp.date > this.ctx.today) this.issue('FUTURE_DATE', col('lastPaid'), `${this.header(st, 'lastPaid')} ${lp.date} is in the future.`);
    }
    const dob = this.date(st, r, 'dob', { personal: true });

    // Contact, identity
    const phones: string[] = [];
    for (const f of ['phone', 'altPhone'] as const) {
      const p = parsePhonesCell(get(f));
      for (const x of p.phones) if (!phones.includes(x)) phones.push(x);
      if (p.bad > 0) this.issue('BAD_PHONE', col(f), `${this.header(st, f)} has ${p.bad === 1 ? 'a number that is' : `${p.bad} numbers that are`} not a 10-digit mobile; ${p.bad === 1 ? 'it is' : 'they are'} not saved.`);
    }
    let aadhaarEnc: string | null = null;
    let aadhaarHash: string | null = null;
    let aadhaarLast4: string | null = null;
    const a = parseAadhaarCell(get('aadhaar'));
    if (a.status === 'full') {
      aadhaarEnc = this.ctx.encryptCell(a.value, rowIndex, 'aadhaar');
      aadhaarHash = this.ctx.hashAadhaar(a.value);
      aadhaarLast4 = a.value.slice(-4);
    } else if (a.status === 'last4') {
      aadhaarLast4 = a.last4;
      this.issue('AADHAAR_MASKED', col('aadhaar'), 'The sheet has only the last 4 digits of the Aadhaar; only those are kept. The full number can be added later at KYC.');
    }
    else if (a.status === 'bad') {
      if (a.reason === 'LENGTH') this.issue('AADHAAR_LENGTH', col('aadhaar'), 'The Aadhaar number does not have 12 digits; it is not stored.');
      else this.issue('AADHAAR_INVALID', col('aadhaar'), a.reason === 'FORMAT' ? 'The Aadhaar cell is not a number; it is not stored.' : 'The Aadhaar number fails the check-digit test (a typing mistake?); it is not stored.');
    }
    let panEnc: string | null = null;
    let panLast4: string | null = null;
    const pan = parsePanCell(get('pan'));
    if (pan.status === 'ok') {
      panEnc = this.ctx.encryptCell(pan.value, rowIndex, 'pan');
      panLast4 = pan.value.slice(-4);
    } else if (pan.status === 'bad') this.issue('BAD_PAN', col('pan'), 'The PAN is not valid (like ABCPE1234F); it is not stored.');

    // Branch
    let branchCode = this.options.defaultBranchCode;
    const branchText = cleanText(get('branch'));
    if (branchText) {
      const b = this.branchByKey.get(branchText.toUpperCase());
      if (b) branchCode = b;
      else this.issue('UNKNOWN_BRANCH', col('branch'), `Branch ${quoteValue(branchText)} is not set up; the customer is placed in ${branchCode ?? "the importing person's branch"}.`);
    }

    // Staff
    const followByName = this.resolveStaff(st, r, 'followBy');
    const supportName = this.resolveStaff(st, r, 'support');

    // Duplicates
    if (concernCode && subHead) {
      const key = loanKey(concernCode, subHead);
      const first = this.loanKeys.get(key);
      if (first) this.issue('DUPLICATE_LOAN_NUMBER', col('subHead'), `Loan number ${subHead} (${concernCode}) also appears on sheet "${first.sheet}" row ${first.row}.`);
      else this.loanKeys.set(key, { sheet, row: r.rowNumber });
      if (this.ctx.existingLoanKeys.has(key)) this.issue('LOAN_ALREADY_EXISTS', col('subHead'), `Loan number ${subHead} (${concernCode}) is already in the system.`);
    }

    const ok = (v: bigint | null | 'bad') => (typeof v === 'bigint' ? v : null);
    const normalised: NormalisedLoan = {
      rowIndex, cid, sno: cleanText(get('sno')), customerName: nameText, nickname: freeText(get('nickname')), aadhaarName: cleanText(get('aadhaarName')),
      aadhaarEnc, aadhaarHash, aadhaarLast4, panEnc, panLast4, phones, dob, address: freeText(get('address')), branchCode, concernCode, loanType,
      subHead, subHeadAsWritten: subHeadRaw, vehicleNo: cleanText(get('vehicleNo'))?.replace(/[\s-]/g, '').toUpperCase() ?? vehicleFromSubHead,
      vehicleName: freeText(get('vehicleName')),
      principalPaise: ok(principal)?.toString() ?? null, pendingPrincipalPaise: ok(pendingPrincipal)?.toString() ?? null,
      pendingInterestPaise: ok(pendingInterest)?.toString() ?? null, interestOrEmiPaise: ok(interestOrEmi)?.toString() ?? null,
      closingPaise: ok(closing)?.toString() ?? null, dueNowPaise: ok(dueNow)?.toString() ?? null, roiBps, loanDate, billDate, monthsDue,
      lastPaidDate, lastPaidPaise: ok(lastPaidPaise)?.toString() ?? null, asOfDate, followByName, supportName,
      ltv: freeText(get('ltv')), remarks: freeText(get('remarks')),
    };
    this.rows.push({ sheet, rowNumber: r.rowNumber, rowIndex, kind: 'DATA', raw, normalised, subtotal: null, cid, subHead });

    // Sums, customer
    const loanMoney: Partial<Record<SubtotalField, bigint>> = {
      principal: ok(principal) ?? undefined, pendingPrincipal: ok(pendingPrincipal) ?? undefined, pendingInterest: ok(pendingInterest) ?? undefined,
      interestOrEmi: ok(interestOrEmi) ?? undefined, closingAmount: ok(closing) ?? undefined, dueNow: ok(dueNow) ?? undefined,
    };
    for (const f of SUBTOTAL_FIELDS) st.sheetSum[f] += loanMoney[f] ?? 0n;
    if (!cid) return;
    const loan: LoanAccum = { rowNumber: r.rowNumber, cid, money: loanMoney, covered: false };
    st.block?.rows.push(loan);
    let c = this.customers.get(cid);
    if (!c) {
      c = {
        cid, sheet, firstRow: r.rowNumber, rows: [], names: [], aadhaars: [], pans: [], dobs: [], branches: [], loans: [], phones: [], statedPaise: 0n,
        headers: { customerName: this.header(st, 'customerName'), aadhaar: this.header(st, 'aadhaar'), pan: this.header(st, 'pan'), dob: this.header(st, 'dob'), branch: this.header(st, 'branch') },
      };
      this.customers.set(cid, c);
    }
    c.rows.push({ sheet, rowNumber: r.rowNumber });
    c.loans.push(loan);
    if (nameText) c.names.push({ v: nameText, row: r.rowNumber });
    for (const p of phones) if (!c.phones.includes(p)) c.phones.push(p);
    if (aadhaarHash) c.aadhaars.push({ hash: aadhaarHash, row: r.rowNumber });
    if (panLast4 && pan.status === 'ok') c.pans.push({ v: this.ctx.hashPan(pan.value), row: r.rowNumber });
    if (dob) c.dobs.push({ v: dob, row: r.rowNumber });
    if (branchText && branchCode) c.branches.push({ v: branchCode, row: r.rowNumber });
    if (loanType && typeof pendingPrincipal === 'bigint') {
      const t = this.totals.byType[loanType];
      t.loans++;
      t.principalPaise += ok(principal) ?? 0n;
      t.pendingPrincipalPaise += pendingPrincipal;
      t.pendingInterestPaise += ok(pendingInterest) ?? 0n;
    }
  }

  // ------------------------------------------------------------ finish

  finish(): CheckOutput {
    if (this.missingAsOf > 0) {
      this.issue('MISSING_AS_OF_DATE', {}, `${this.missingAsOf} loan row(s) have no balance as-of date. Enter "balances as of" on the mapping step, or map an as-of date column.`);
    }
    const aadhaarOwner = new Map<string, string>();
    const panOwner = new Map<string, string>();
    const phoneOwner = new Map<string, string>();
    for (const c of this.customers.values()) {
      const at = { sheet: c.sheet, row: c.firstRow, cid: c.cid };
      if (this.ctx.existingCids.has(c.cid)) this.issue('CUSTOMER_ALREADY_EXISTS', { ...at, column: c.headers.customerName ?? null }, `${c.cid} already exists in the system.`);
      if (c.names.length === 0) this.issue('MISSING_CUSTOMER_NAME', { ...at, column: c.headers.customerName ?? null }, `${c.cid} has no customer name on any row.`);
      const conflicts = (list: { v: string; row: number }[], same: (a: string, b: string) => boolean) => list.filter((x) => !same(x.v, list[0]!.v));
      const nameConflicts = conflicts(c.names, (a, b) => sameName(a, b));
      if (nameConflicts.length) this.conflict(c, 'customerName', 'names', [c.names[0]!.row, ...nameConflicts.map((x) => x.row)]);
      for (const [field, list, what] of [['pan', c.pans, 'PAN numbers'], ['dob', c.dobs, 'dates of birth'], ['branch', c.branches, 'branches']] as const) {
        const diff = conflicts(list, (a, b) => a === b);
        if (diff.length) this.conflict(c, field, what, [list[0]!.row, ...diff.map((x) => x.row)]);
      }
      const hashes = [...new Set(c.aadhaars.map((x) => x.hash))];
      if (hashes.length > 1) {
        const rows = c.aadhaars.filter((x, i, all) => all.findIndex((y) => y.hash === x.hash) === i).map((x) => x.row);
        this.issue('CONFLICTING_AADHAAR', { ...at, column: c.headers.aadhaar ?? null }, `${c.cid}: rows ${rowsList(rows)} give different Aadhaar numbers.`);
      } else if (hashes.length === 1) {
        const other = aadhaarOwner.get(hashes[0]!);
        if (other) this.issue('DUPLICATE_AADHAAR', { ...at, column: c.headers.aadhaar ?? null }, `${other} and ${c.cid} have the same Aadhaar number.`);
        else aadhaarOwner.set(hashes[0]!, c.cid);
        const existing = this.ctx.existingAadhaarHashes.get(hashes[0]!);
        if (existing && existing !== c.cid) this.issue('AADHAAR_ALREADY_REGISTERED', { ...at, column: c.headers.aadhaar ?? null }, `The Aadhaar number of ${c.cid} already belongs to customer ${existing}.`, { existingCid: existing });
      }
      const panHashes = [...new Set(c.pans.map((x) => x.v))];
      if (panHashes.length === 1) {
        const other = panOwner.get(panHashes[0]!);
        if (other) this.issue('DUPLICATE_PAN', { ...at, column: c.headers.pan ?? null }, `${other} and ${c.cid} have the same PAN.`);
        else panOwner.set(panHashes[0]!, c.cid);
        const existing = this.ctx.existingPanHashes.get(panHashes[0]!);
        if (existing && existing !== c.cid) this.issue('PAN_ALREADY_REGISTERED', { ...at, column: c.headers.pan ?? null }, `The PAN of ${c.cid} already belongs to customer ${existing}.`, { existingCid: existing });
      }
      // Phones are only reported (families and shops share numbers): once per customer, never the number itself.
      let sharedInBatch: string | null = null;
      let sharedWithExisting: string | null = null;
      for (const p of c.phones) {
        const h = this.ctx.hashPhone(p);
        const other = phoneOwner.get(h);
        if (other && other !== c.cid) sharedInBatch ??= other;
        else if (!other) phoneOwner.set(h, c.cid);
        const existing = this.ctx.existingPhoneHashes.get(h);
        if (existing && existing !== c.cid) sharedWithExisting ??= existing;
      }
      if (sharedInBatch) this.issue('DUPLICATE_PHONE', { ...at, column: null }, `${sharedInBatch} and ${c.cid} have a mobile number in common.`);
      if (sharedWithExisting) this.issue('PHONE_ALREADY_REGISTERED', { ...at, column: null }, `A mobile number of ${c.cid} is already saved for customer ${sharedWithExisting}.`);
      if (c.phones.length > this.ctx.maxPhones) {
        this.issue('TOO_MANY_PHONES', { ...at, column: null }, `${c.cid} has ${c.phones.length} different mobile numbers; the first ${this.ctx.maxPhones} are saved and the rest are not.`);
      }
      const uncovered = c.loans.filter((l) => !l.covered).reduce((a, l) => a + (l.money.pendingPrincipal ?? 0n) + (l.money.pendingInterest ?? 0n), 0n);
      this.totals.perCustomerPaise[c.cid] = c.statedPaise + uncovered;
    }
    for (const u of this.unknownStaff.values()) {
      const candidates = this.ctx.staff
        .map((s) => ({ staffId: s.id, name: s.name, score: nameSimilarity(u.name, s.name) }))
        .filter((x) => x.score >= 0.6)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);
      const role = /support/i.test(u.column) ? 'support staff' : 'follow-by staff';
      this.issue('UNKNOWN_STAFF', { sheet: u.sheet, row: u.row, column: u.column },
        `${quoteValue(u.name)} in ${u.column} (${u.rows} row${u.rows === 1 ? '' : 's'}) is not a staff member${candidates[0] ? `. Did you mean ${candidates[0].name}?` : '.'} Until it is linked, these loans have no ${role}.`,
        { staffName: u.name, staffNameNormalised: u.norm, candidates, rows: u.rows });
    }
    this.totals.customers = this.customers.size;
    this.totals.loans = this.rows.filter((r) => r.kind === 'DATA').length;
    return { rows: this.rows, issues: this.issues, totals: this.totals, subtotalChecks: this.checks };
  }

  private conflict(c: CustomerAccum, field: ImportTargetField, what: string, rows: number[]) {
    this.issue('CONFLICTING_CUSTOMER_DETAILS', { sheet: c.sheet, row: c.firstRow, column: c.headers[field] ?? null, cid: c.cid },
      `${c.cid}: rows ${rowsList(rows)} give different ${what}; the value on row ${rows[0]} is used.`);
  }
}

export function runChecks(input: { bytes: Uint8Array; kind: FileKind; scan: WorkbookScan; mapping: StoredMapping; ctx: CheckContext }): CheckOutput {
  const { scan, mapping } = input;
  const engine = new Engine(input.ctx, mapping.options, scan.date1904);
  for (const u of scan.unreadable) {
    engine.issue('SHEET_UNREADABLE', { sheet: u.sheet }, u.reason === 'EMPTY' ? `Sheet "${u.sheet}" is empty.` : `Sheet "${u.sheet}" has no header row the importer could find; it is not imported.`);
  }
  const included: SheetLayout[] = [];
  const states = new Map<string, SheetState>();
  for (const layout of scan.layouts) {
    const m = mapping.columns[layout.sheet];
    if (layout.hidden) {
      const imported = !!m && Object.values(m).some((f) => f);
      engine.issue('HIDDEN_SHEET', { sheet: layout.sheet }, imported
        ? `Sheet "${layout.sheet}" is hidden in Excel and is being imported. Make sure that is intended.`
        : `Sheet "${layout.sheet}" is hidden in Excel and is left out.`);
    }
    if (!m || !Object.values(m).some((f) => f)) {
      engine.issue('SHEET_NOT_IMPORTED', { sheet: layout.sheet }, `Sheet "${layout.sheet}" (${layout.dataRowCount} rows) is left out of this import.`);
      continue;
    }
    included.push(layout);
    states.set(layout.sheet, engine.beginSheet(layout, m));
  }
  forEachDataRow(input.bytes, input.kind, included, (r) => engine.row(states.get(r.layout.sheet)!, r));
  for (const st of states.values()) engine.endSheet(st);
  return engine.finish();
}
