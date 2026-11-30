// Owner: 3a track A. Exact arithmetic and calendar helpers for the interest engine (pure; not exported from the index,
// except tenureEndDate, which interest.ts re-exports for the agreement PDF).
import { addDays, isIsoDate } from './dates';
import { groupIndian } from './format';
import { formatINR, type RoundingMode } from './money';
import type { RoundingTieBreak, SchemeConfigV2 } from './scheme-v2';

// ---------- exact rationals (paise) ----------

/** n / d with d > 0, always reduced. Money stays exact until the scheme says to round. */
export interface Rational {
  n: bigint;
  d: bigint;
}

const abs = (x: bigint) => (x < 0n ? -x : x);
function gcd(a: bigint, b: bigint): bigint {
  a = abs(a);
  b = abs(b);
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

export function rat(n: bigint, d: bigint = 1n): Rational {
  if (d === 0n) throw new RangeError('Division by zero');
  if (d < 0n) [n, d] = [-n, -d];
  const g = gcd(n, d) || 1n;
  return { n: n / g, d: d / g };
}

export const ZERO: Rational = { n: 0n, d: 1n };
export const addR = (a: Rational, b: Rational): Rational => rat(a.n * b.d + b.n * a.d, a.d * b.d);
export const subR = (a: Rational, b: Rational): Rational => rat(a.n * b.d - b.n * a.d, a.d * b.d);
export const mulR = (a: Rational, b: Rational): Rational => rat(a.n * b.n, a.d * b.d);
export const sumR = (xs: readonly Rational[]): Rational => xs.reduce(addR, ZERO);
export const isZeroR = (a: Rational) => a.n === 0n;
export const isInteger = (a: Rational) => a.d === 1n;

/** "5901000" or "177030001/3" (the contract's `unroundedPaise`). */
export const ratToString = (a: Rational): string => (a.d === 1n ? a.n.toString() : `${a.n}/${a.d}`);

/** Largest whole number of paise ≤ a (works for negatives). */
export function floorR(a: Rational): bigint {
  const q = a.n / a.d;
  return a.n < 0n && q * a.d !== a.n ? q - 1n : q;
}

/**
 * Rounds a non-negative exact amount of paise per the scheme: PAISA / RUPEE to the nearest unit (an exact half per
 * `tie`), RUPEE_UP always up to the next rupee.
 */
export function roundR(a: Rational, mode: RoundingMode, tie: RoundingTieBreak | null): bigint {
  if (a.n < 0n) throw new RangeError('Only non-negative amounts are rounded');
  const unit = mode === 'PAISA' ? 1n : 100n;
  const den = a.d * unit;
  const q = a.n / den;
  const r = a.n % den;
  if (r === 0n) return q * unit;
  if (mode === 'RUPEE_UP') return (q + 1n) * unit;
  const twice = 2n * r;
  if (twice > den) return (q + 1n) * unit;
  if (twice < den) return q * unit;
  // An exact half: the scheme's tie-break (required for PAISA / RUPEE).
  if (tie === 'HALF_UP') return (q + 1n) * unit;
  if (tie === 'HALF_EVEN') return (q % 2n === 0n ? q : q + 1n) * unit;
  throw new RangeError('This rounding needs a tie-break rule');
}

/** ₹4,500 when whole paise; ₹4,438.3561… (4 decimals of a rupee, "…" when cut short) otherwise. */
export function formatExact(a: Rational): string {
  if (isInteger(a)) return formatINR(a.n, { paise: 'auto' });
  const negative = a.n < 0n;
  const n = abs(a.n);
  // rupees × 10^4 = paise × 100
  const scaled = (n * 100n) / a.d;
  const cut = scaled * a.d !== n * 100n;
  const rupees = scaled / 10_000n;
  const frac = (scaled % 10_000n).toString().padStart(4, '0');
  return `${negative ? '-' : ''}₹${groupIndian(rupees.toString())}.${frac}${cut ? '…' : ''}`;
}

/** ₹1,234.50 style with a leading minus for negatives (for the ROUNDING line). */
export const formatSigned = (p: bigint): string => formatINR(p, { paise: 'auto' });

// ---------- calendar (YYYY-MM-DD ⇄ day numbers, UTC so no time-zone drift) ----------

const MS_PER_DAY = 86_400_000;

export function dayNo(iso: string): number {
  return Math.round(Date.parse(`${iso}T00:00:00Z`) / MS_PER_DAY);
}

export function isoOf(day: number): string {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export const daysInYear = (y: number) => (isLeap(y) ? 366 : 365);
export function daysInMonth(y: number, m: number): number {
  return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
}

export const yearOf = (day: number) => Number(isoOf(day).slice(0, 4));

/** Day number of 1 January of `y`. */
export const jan1 = (y: number) => dayNo(`${y}-01-01`);

/** Day number of the 1st of the month after `day`'s month. */
export function firstOfNextMonth(day: number): number {
  const [y, m] = isoOf(day).split('-').map(Number) as [number, number];
  return m === 12 ? dayNo(`${y + 1}-01-01`) : dayNo(`${y}-${String(m + 1).padStart(2, '0')}-01`);
}

/** The same day `k` months later; when that month has no such day, its last day (31 Jan → 28/29 Feb). */
export function addMonthsClamped(iso: string, k: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const total = m - 1 + k;
  const ny = y + Math.floor(total / 12);
  const nm = (((total % 12) + 12) % 12) + 1;
  const nd = Math.min(d, daysInMonth(ny, nm));
  return `${ny}-${String(nm).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
}

/**
 * The date the tenure ends: the loan date (an imported loan's original loan date, for the engine) plus the scheme's
 * tenure. Days are added as days; months follow monthCounting — the same day of the month (that month's last day when
 * it has no such day) or 30 days per month. The one helper for the interest engine (penal after the tenure end) and
 * the agreement PDF ({{tenureEndDate}}), so the two never disagree.
 */
export function tenureEndDate(loanDate: string, t: Pick<SchemeConfigV2, 'tenure' | 'monthCounting'>): string {
  if (!isIsoDate(loanDate)) throw new RangeError(`Not a date: ${loanDate}`);
  if (t.tenure.unit === 'DAYS') return addDays(loanDate, t.tenure.count);
  switch (t.monthCounting) {
    case 'CALENDAR_FROM_LOAN_DATE': return addMonthsClamped(loanDate, t.tenure.count);
    case 'BLOCKS_OF_30_DAYS': return addDays(loanDate, 30 * t.tenure.count);
    case null: throw new RangeError('A tenure in months needs the scheme to say what one month is');
    default: {
      const unknown: never = t.monthCounting;
      throw new RangeError(`Unknown month counting: ${String(unknown)}`);
    }
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 15 Mar 2026 */
export function formatDay(day: number): string {
  const [y, m, d] = isoOf(day).split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
