/**
 * Pure readers for single spreadsheet cells (Indian money formats, Excel serial and text dates, phones, Aadhaar …).
 * Money never passes through a JS number: numeric cells keep the exact text Excel stored, and amounts are scaled with
 * bigint arithmetic.
 */
import { CID_PATTERN, formatCid, isIsoDate, isValidAadhaar, isValidPan, normalisePan, normalizeMobile, type LoanType } from '@mmgc/domain';

export type CellKind = 'string' | 'number' | 'date' | 'percent' | 'bool' | 'error';

/** How a cell takes part in a merged range: the top-left cell, or a copy of it (same row / another row). */
export interface CellMerge {
  origin: boolean;
  /** The range spans more than one row. */
  vertical: boolean;
  firstRow: number;
  lastRow: number;
  /** 0-based columns of the range. */
  firstCol: number;
  lastCol: number;
}

export interface Cell {
  /** Display text: strings trimmed by the caller; numbers as stored in the file; dates as YYYY-MM-DD. */
  text: string;
  kind: CellKind;
  /** The formula when the cell had one (e.g. "SUM(F3:F5)"). */
  formula?: string;
  /** A formula whose result was never saved (the file was not calculated in Excel): the value is unknown. */
  uncalculated?: boolean;
  merge?: CellMerge;
}

const isBlank = (c: Cell | undefined): c is undefined => !c || c.text.trim() === '';

/** "1.2345E5" -> "123450"; plain decimals pass through. Returns null for anything that is not a number. */
export function toPlainDecimal(input: string): string | null {
  const t = input.trim();
  const plain = /^([+-]?)(\d+)(?:\.(\d*))?$|^([+-]?)\.(\d+)$/.exec(t);
  if (plain) return t.startsWith('.') || t.startsWith('-.') || t.startsWith('+.') ? t.replace(/^([+-]?)\./, '$10.') : t;
  const exp = /^([+-]?)(\d+)(?:\.(\d*))?[eE]([+-]?\d{1,3})$/.exec(t);
  if (!exp) return null;
  const sign = exp[1] === '-' ? '-' : '';
  const int = exp[2]!;
  const frac = exp[3] ?? '';
  const e = Number(exp[4]);
  let digits = int + frac;
  let point = int.length + e;
  if (point <= 0) {
    digits = '0'.repeat(1 - point) + digits;
    point = 1;
  }
  if (point >= digits.length) digits = digits + '0'.repeat(point - digits.length);
  const whole = digits.slice(0, point).replace(/^0+(?=\d)/, '');
  const rest = digits.slice(point);
  return `${sign}${whole}${rest ? `.${rest}` : ''}`;
}

interface Scaled { value: bigint; rounded: boolean }

/**
 * A decimal string times 10^scale, rounded half-up. Extra digits that are float noise from a numeric cell
 * (…0000001 / …9999999) are rounded without being reported.
 */
function scaleDecimal(decimal: string, scale: number, numericCell: boolean): Scaled | null {
  const m = /^([+-]?)(\d+)(?:\.(\d*))?$/.exec(decimal);
  if (!m) return null;
  const negative = m[1] === '-';
  const frac = m[3] ?? '';
  const kept = frac.slice(0, scale).padEnd(scale, '0');
  const rest = frac.slice(scale);
  let value = BigInt(m[2]! + kept);
  let rounded = false;
  if (/[1-9]/.test(rest)) {
    if (rest[0]! >= '5') value += 1n;
    const noise = numericCell && /^(0{5,}|9{5,})/.test(rest);
    rounded = !noise;
  }
  return { value: negative ? -value : value, rounded };
}

export type MoneyResult = { status: 'ok'; paise: bigint; rounded: boolean } | { status: 'empty' } | { status: 'bad' };

const ZERO_WORDS = new Set(['-', '--', '—', '–', 'nil', 'null', 'none', 'zero']);
/** Paise beyond 15 digits do not fit the database safely (see paiseString). */
const MAX_PAISE = 10n ** 15n;

/** "1,23,456.78", "₹ 1,23,456", "Rs. 5000", "5,000/-", "(1,234)" (negative), "-" (zero). */
export function parseMoneyCell(cell: Cell | undefined): MoneyResult {
  if (isBlank(cell)) return { status: 'empty' };
  let t = cell.text.trim().toLowerCase();
  if (ZERO_WORDS.has(t)) return { status: 'ok', paise: 0n, rounded: false };
  let negative = false;
  const paren = /^\((.*)\)$/.exec(t);
  if (paren) {
    negative = true;
    t = paren[1]!;
  }
  if (t.startsWith('-')) {
    negative = !negative;
    t = t.slice(1).trim();
  }
  t = t.replace(/^(₹|rs\.?|inr)\s*/, '').replace(/\s*\/-$/, '').replace(/\s/g, '');
  if (t.startsWith('-')) {
    negative = !negative;
    t = t.slice(1);
  }
  // Commas must group digits the Indian way (1,23,45,678) or the Western way (12,345,678); anything else is a typo.
  if (t.includes(',')) {
    const int = t.split('.')[0]!;
    if (!/^\d{1,3}(,\d{3})+$/.test(int) && !/^\d{1,2}(,\d{2})*,\d{3}$/.test(int)) return { status: 'bad' };
    t = t.replace(/,/g, '');
  }
  const plain = toPlainDecimal(t);
  if (plain === null || plain.startsWith('-') || plain.startsWith('+')) return { status: 'bad' };
  const scaled = scaleDecimal(plain, 2, cell.kind === 'number');
  if (!scaled || scaled.value >= MAX_PAISE) return { status: 'bad' };
  return { status: 'ok', paise: negative ? -scaled.value : scaled.value, rounded: scaled.rounded };
}

// ---------------------------------------------------------------- dates

const DAY_MS = 86_400_000;
const EPOCH_1900 = Date.UTC(1899, 11, 30);
const EPOCH_1904 = Date.UTC(1904, 0, 1);

/** Excel serial day number -> YYYY-MM-DD (the time part is dropped). */
export function serialToIsoDate(serial: number, date1904 = false): string {
  const day = Math.floor(serial);
  return new Date((date1904 ? EPOCH_1904 : EPOCH_1900) + day * DAY_MS).toISOString().slice(0, 10);
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
const monthNumber = (name: string): number | null => {
  const k = name.toLowerCase();
  return MONTHS[k] ?? MONTHS[k.slice(0, 3)] ?? null;
};

export type DateResult = { status: 'ok'; iso: string } | { status: 'empty' } | { status: 'bad'; monthDayOrder?: true };

function iso(y: number, m: number, d: number): string | null {
  const s = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isIsoDate(s) ? s : null;
}

/** Two-digit years: 00–(this year + 1) are 20xx, the rest 19xx (dates of birth). */
function fullYear(y: string, today: string): number {
  if (y.length === 4) return Number(y);
  const yy = Number(y);
  const thisYear = Number(today.slice(0, 4));
  return 2000 + yy <= thisYear + 1 ? 2000 + yy : 1900 + yy;
}

/** Excel serials for 1954–2119 when digits were typed as text. */
const TEXT_SERIAL = /^\d{5}(\.\d+)?$/;

/**
 * Indian day-first dates: dd-mm-yyyy, dd/mm/yy, dd.mm.yyyy, "12-Jan-24", "12 January 2024", ISO, "Jan 12, 2024",
 * Excel serials. A time after the date is ignored. Month/day order (01/13/2024) is reported, never swapped.
 */
export function parseDateCell(cell: Cell | undefined, today: string, date1904 = false): DateResult {
  if (isBlank(cell)) return { status: 'empty' };
  const t = cell.text.trim();
  if (cell.kind === 'date') return isIsoDate(t.slice(0, 10)) ? { status: 'ok', iso: t.slice(0, 10) } : { status: 'bad' };
  if (cell.kind === 'number' || TEXT_SERIAL.test(t)) {
    const plain = toPlainDecimal(t);
    const v = plain === null ? NaN : Number(plain);
    if (Number.isFinite(v) && v >= 61 && v < 2_958_466) return { status: 'ok', iso: serialToIsoDate(v, date1904) };
    return { status: 'bad' };
  }
  const isoM = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(t);
  if (isoM) {
    const r = iso(Number(isoM[1]), Number(isoM[2]), Number(isoM[3]));
    return r ? { status: 'ok', iso: r } : { status: 'bad' };
  }
  const dmy = /^(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{2}|\d{4})(?:\s+.*)?$/.exec(t);
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    const r = iso(fullYear(dmy[3]!, today), m, d);
    if (r) return { status: 'ok', iso: r };
    return m > 12 && d <= 12 ? { status: 'bad', monthDayOrder: true } : { status: 'bad' };
  }
  const dMonY = /^(\d{1,2})(?:st|nd|rd|th)?[\s\-/.,]*([A-Za-z]{3,9})[\s\-/.,]*(\d{2}|\d{4})(?:\s+.*)?$/.exec(t);
  if (dMonY) {
    const m = monthNumber(dMonY[2]!);
    const r = m ? iso(fullYear(dMonY[3]!, today), m, Number(dMonY[1])) : null;
    return r ? { status: 'ok', iso: r } : { status: 'bad' };
  }
  const monDY = /^([A-Za-z]{3,9})[\s\-/.]*(\d{1,2})(?:st|nd|rd|th)?[\s,\-/.]+(\d{2}|\d{4})(?:\s+.*)?$/.exec(t);
  if (monDY) {
    const m = monthNumber(monDY[1]!);
    const r = m ? iso(fullYear(monDY[3]!, today), m, Number(monDY[2])) : null;
    return r ? { status: 'ok', iso: r } : { status: 'bad' };
  }
  return { status: 'bad' };
}

// ---------------------------------------------------------------- rates, counts

export type RoiResult = { status: 'ok'; bps: number; rounded: boolean } | { status: 'empty' } | { status: 'bad' };

/** Rate of interest per month in % ("2%", "2.75", a %-formatted 0.02) -> basis points (2% = 200). */
export function parseRoiCell(cell: Cell | undefined): RoiResult {
  if (isBlank(cell)) return { status: 'empty' };
  const t = cell.text.trim().replace(/\s*(%|percent|p\.?m\.?|per\s*month)\s*$/i, '').replace(/\s*%\s*/, '').trim();
  const plain = toPlainDecimal(t);
  if (plain === null || plain.startsWith('-')) return { status: 'bad' };
  const scaled = scaleDecimal(plain, cell.kind === 'percent' ? 4 : 2, cell.kind !== 'string');
  if (!scaled || scaled.value > 100_000n) return { status: 'bad' };
  return { status: 'ok', bps: Number(scaled.value), rounded: scaled.rounded };
}

export type MonthsResult = { status: 'ok'; months: number } | { status: 'empty' } | { status: 'bad' };

export function parseMonthsCell(cell: Cell | undefined): MonthsResult {
  if (isBlank(cell)) return { status: 'empty' };
  const t = cell.text.trim().replace(/\s*(m|mo|mos|month|months)\.?$/i, '');
  const plain = toPlainDecimal(t);
  const m = plain === null ? null : /^(\d{1,4})(?:\.0*)?$/.exec(plain);
  return m ? { status: 'ok', months: Number(m[1]) } : { status: 'bad' };
}

// ---------------------------------------------------------------- identity

/** Every 10-digit mobile in the cell ("98765 43210 / +91 91234-56780"); pieces that are not mobiles are counted. */
export function parsePhonesCell(cell: Cell | undefined): { phones: string[]; bad: number } {
  if (isBlank(cell)) return { phones: [], bad: 0 };
  const text = cell.kind === 'number' ? (toPlainDecimal(cell.text) ?? cell.text) : cell.text;
  const phones: string[] = [];
  let bad = 0;
  for (const piece of text.split(/[/,;&|\n]+|\bor\b/i)) {
    if (!/\d/.test(piece)) continue;
    const p = normalizeMobile(piece);
    if (p) {
      if (!phones.includes(p)) phones.push(p);
    } else bad++;
  }
  return { phones, bad };
}

export type AadhaarResult =
  | { status: 'full'; value: string }
  | { status: 'last4'; last4: string }
  | { status: 'empty' }
  | { status: 'bad'; reason: 'LENGTH' | 'CHECKSUM' | 'FORMAT' };

/** A full Aadhaar (12 digits, Verhoeff), or a masked one ("XXXX XXXX 1234") of which only the last 4 are kept. */
export function parseAadhaarCell(cell: Cell | undefined): AadhaarResult {
  if (isBlank(cell)) return { status: 'empty' };
  const raw = cell.kind === 'number' ? (toPlainDecimal(cell.text) ?? cell.text) : cell.text;
  const masked = /^[xX*]{4}[\s-]?[xX*]{4}[\s-]?(\d{4})$/.exec(raw.trim());
  if (masked) return { status: 'last4', last4: masked[1]! };
  const digits = raw.replace(/[\s-]+/g, '');
  if (!/^\d+$/.test(digits)) return { status: 'bad', reason: 'FORMAT' };
  if (digits.length !== 12) return { status: 'bad', reason: 'LENGTH' };
  return isValidAadhaar(digits) ? { status: 'full', value: digits } : { status: 'bad', reason: 'CHECKSUM' };
}

export function parsePanCell(cell: Cell | undefined): { status: 'ok'; value: string } | { status: 'empty' } | { status: 'bad' } {
  if (isBlank(cell)) return { status: 'empty' };
  return isValidPan(cell.text) ? { status: 'ok', value: normalisePan(cell.text) } : { status: 'bad' };
}

/** 'aadhaar' / 'pan' when the value looks like one, wherever it appears (such cells are sealed even in unmapped columns). */
export function looksSensitive(text: string): 'aadhaar' | 'pan' | null {
  const t = text.trim();
  if (/^\d{4}[\s-]?\d{4}[\s-]?\d{4}$/.test(t)) return 'aadhaar';
  if (/^[A-Za-z]{5}\d{4}[A-Za-z]$/.test(t)) return 'pan';
  return null;
}

export type CidResult = { status: 'ok'; cid: string; reformatted: boolean } | { status: 'empty' } | { status: 'bad' };

/** "CID0187" is kept as written; "CID-187", "cid187" or 187 become CID0187 (reported as reformatted). */
export function parseCidCell(cell: Cell | undefined): CidResult {
  if (isBlank(cell)) return { status: 'empty' };
  const s = cell.text.replace(/\s+/g, '').toUpperCase();
  if (CID_PATTERN.test(s)) return { status: 'ok', cid: s, reformatted: false };
  const m = /^(?:CID|C\.?ID\.?)?[-_.#:/]*(\d{1,9})(?:\.0+)?$/.exec(s);
  if (!m) return { status: 'bad' };
  const num = Number(m[1]);
  if (num < 1) return { status: 'bad' };
  return { status: 'ok', cid: formatCid(num), reformatted: true };
}

// ---------------------------------------------------------------- loans

const LOAN_TYPE_WORDS: Record<LoanType, string[]> = {
  GOLD: ['gold', 'goldloan', 'g', 'gl', 'jewel', 'jewelloan', 'jl', 'jewelry', 'jewellery'],
  UNSECURED: ['unsecured', 'unsecure', 'unsecuredloan', 'us', 'usl', 'unsec', 'personal', 'personalloan', 'pl'],
  BIKE: ['bike', 'bikeloan', 'twowheeler', 'twowheelerloan', '2w', '2wheeler', 'tw', 'motorcycle', 'scooter', 'bi'],
  CAR: ['car', 'carloan', 'fourwheeler', 'fourwheelerloan', '4w', '4wheeler', 'fw'],
};
const LOAN_TYPE_BY_WORD = new Map<string, LoanType>(
  Object.entries(LOAN_TYPE_WORDS).flatMap(([type, words]) => words.map((w) => [w, type as LoanType])),
);

export function parseLoanTypeText(text: string): LoanType | null {
  return LOAN_TYPE_BY_WORD.get(text.toLowerCase().replace(/[^a-z0-9]/g, '')) ?? null;
}

export function parseLoanTypeCell(cell: Cell | undefined): LoanType | null {
  return isBlank(cell) ? null : parseLoanTypeText(cell.text);
}

/** Loan type from a sheet name such as "GOLD OPEN" or "UNSECURE OPEN" (null when the name does not say). */
export function loanTypeFromSheetName(name: string): LoanType | null {
  const words = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (const w of words) {
    const t = LOAN_TYPE_BY_WORD.get(w);
    if (t && w.length > 2) return t;
  }
  return null;
}

/** Loan type from the sub head prefix ("BIKE-Bi013" -> BIKE, "CAR 12" -> CAR). */
export function loanTypeFromSubHead(subHead: string): LoanType | null {
  const m = /^([A-Za-z]+)/.exec(subHead);
  if (!m) return null;
  const w = m[1]!.toLowerCase();
  return w === 'bike' || w === 'car' ? parseLoanTypeText(w) : null;
}

const VEHICLE_AT_END = /(^|[\s/,|]+)([A-Za-z]{2}[\s-]?\d{1,2}[\s-]?[A-Za-z]{0,3}[\s-]?\d{4})$/;

/** "MAX578 TN38BX4521" -> loan number MAX578 + vehicle TN38BX4521. Spaces are collapsed; the rest is kept as written. */
export function splitSubHead(text: string): { subHead: string; vehicleNo: string | null } {
  const t = text.replace(/\s+/g, ' ').trim();
  const m = VEHICLE_AT_END.exec(t);
  if (m && m.index + m[1]!.length > 0) {
    const rest = t.slice(0, m.index).replace(/[\s/,|-]+$/, '').trim();
    if (rest !== '') return { subHead: rest, vehicleNo: m[2]!.replace(/[\s-]/g, '').toUpperCase() };
  }
  return { subHead: t, vehicleNo: null };
}

const DATE_PREFIX = /^(\d{1,2}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*(?:\d{4}|\d{2})|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[\s-][A-Za-z]{3,9}[\s-,]+(?:\d{4}|\d{2}))/;

/** "12-01-2024 / 5,000" (last paid date and amount in one cell). */
export function parseLastPaidCell(cell: Cell | undefined, today: string, date1904 = false): { date: string | null; paise: bigint | null; ok: boolean } {
  if (isBlank(cell)) return { date: null, paise: null, ok: true };
  if (cell.kind !== 'string') {
    const d = parseDateCell(cell, today, date1904);
    return d.status === 'ok' ? { date: d.iso, paise: null, ok: true } : { date: null, paise: null, ok: false };
  }
  const t = cell.text.trim();
  const m = DATE_PREFIX.exec(t);
  if (!m) return { date: null, paise: null, ok: false };
  const d = parseDateCell({ text: m[1]!, kind: 'string' }, today);
  if (d.status !== 'ok') return { date: null, paise: null, ok: false };
  const rest = t.slice(m[0].length).replace(/^[\s/|;:,-]+/, '');
  if (rest === '') return { date: d.iso, paise: null, ok: true };
  const money = parseMoneyCell({ text: rest, kind: 'string' });
  return money.status === 'ok' && money.paise >= 0n ? { date: d.iso, paise: money.paise, ok: true } : { date: d.iso, paise: null, ok: false };
}

/** Collapses whitespace; empty -> null. */
export function cleanText(cell: Cell | undefined): string | null {
  if (isBlank(cell)) return null;
  const t = cell.text.replace(/\s+/g, ' ').trim();
  return t === '' ? null : t;
}
