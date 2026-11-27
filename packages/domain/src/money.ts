import { groupIndian } from './format';

/** Money is always a whole number of paise. ₹1 = 100n. */
export type Paise = bigint;
export type PaiseDisplay = 'auto' | 'always' | 'never';
export const ROUNDING_MODES = ['PAISA', 'RUPEE', 'RUPEE_UP'] as const;
export type RoundingMode = (typeof ROUNDING_MODES)[number];

export class MoneyParseError extends Error {
  constructor(public readonly input: string, message: string) {
    super(message);
    this.name = 'MoneyParseError';
  }
}

const MONEY_RE = /^(-)?(\d+)(?:\.(\d{1,2}))?$/;

/** Parses what a person types ("25,200.50", "₹ 7") into paise. */
export function parseRupees(input: string): Paise {
  const cleaned = input.replace(/[₹,\s]/g, '');
  if (cleaned === '') throw new MoneyParseError(input, 'Enter an amount');
  const m = MONEY_RE.exec(cleaned);
  if (!m) throw new MoneyParseError(input, 'Enter rupees like 25200 or 25,200.50');
  const sign = m[1];
  const rupees = m[2] ?? '0';
  const paise = (m[3] ?? '').padEnd(2, '0');
  const value = BigInt(rupees) * 100n + BigInt(paise === '' ? '0' : paise);
  return sign ? -value : value;
}

/** ₹1,23,456.78 — Indian grouping. */
export function formatINR(value: Paise, opts: { paise?: PaiseDisplay; symbol?: boolean } = {}): string {
  const { paise = 'auto', symbol = true } = opts;
  const negative = value < 0n;
  const abs = negative ? -value : value;
  let rupees = abs / 100n;
  let p = abs % 100n;
  if (paise === 'never') {
    if (p >= 50n) rupees += 1n;
    p = 0n;
  }
  const showPaise = paise === 'always' || (paise === 'auto' && p !== 0n);
  const body = groupIndian(rupees.toString()) + (showPaise ? `.${p.toString().padStart(2, '0')}` : '');
  return `${negative ? '-' : ''}${symbol ? '₹' : ''}${body}`;
}

const CRORE: Paise = 100n * 10_000_000n;
const LAKH: Paise = 100n * 100_000n;

/** ₹64.83 Cr / ₹12.50 L / ₹59,010 — for dashboard tiles only. */
export function formatINRShort(value: Paise): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const scaled = (unit: Paise, suffix: string) => {
    const hundredths = divHalfUp(abs * 100n, unit);
    return `${negative ? '-' : ''}₹${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')} ${suffix}`;
  };
  if (abs >= CRORE) return scaled(CRORE, 'Cr');
  if (abs >= LAKH) return scaled(LAKH, 'L');
  return formatINR(value, { paise: 'never' });
}

function assertPositiveDivisor(d: bigint): void {
  if (d <= 0n) throw new RangeError('Divisor must be positive');
}

/** n / d rounded half-up (n >= 0). */
export function divHalfUp(n: bigint, d: bigint): bigint {
  assertPositiveDivisor(d);
  if (n < 0n) return -divHalfUp(-n, d);
  return (n * 2n + d) / (2n * d);
}

/** n / d rounded up (n >= 0). */
export function divCeil(n: bigint, d: bigint): bigint {
  assertPositiveDivisor(d);
  if (n < 0n) return -divCeil(-n, d);
  return (n + d - 1n) / d;
}

/** Divides a paise numerator and rounds to the scheme's rounding unit. */
export function divRound(n: bigint, d: bigint, mode: RoundingMode): Paise {
  assertPositiveDivisor(d);
  switch (mode) {
    case 'PAISA':
      return divHalfUp(n, d);
    case 'RUPEE':
      return divHalfUp(n, d * 100n) * 100n;
    case 'RUPEE_UP':
      return divCeil(n, d * 100n) * 100n;
  }
}

/** amount × rate%, where rateBps is basis points (3% = 300). */
export function percentOf(amount: Paise, rateBps: number, mode: RoundingMode): Paise {
  if (!Number.isInteger(rateBps)) throw new RangeError('rateBps must be an integer');
  return divRound(amount * BigInt(rateBps), 10_000n, mode);
}
