import { groupIndian } from './format';

/** Gold weight is always a whole number of milligrams. */
export type Milligrams = number;

export class WeightParseError extends Error {
  constructor(public readonly input: string, message: string) {
    super(message);
    this.name = 'WeightParseError';
  }
}

const W_RE = /^(\d+)(?:\.(\d{1,3}))?$/;

/** "12.345" (grams) -> 12345 mg. */
export function parseGrams(input: string): Milligrams {
  const cleaned = input.replace(/[,\s]/g, '').replace(/g$/i, '');
  const m = W_RE.exec(cleaned);
  if (!m) throw new WeightParseError(input, 'Enter grams like 12.345 (up to 3 decimals)');
  const mg = Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0') || '0');
  if (!Number.isSafeInteger(mg)) throw new WeightParseError(input, 'Weight is too large');
  return mg;
}

/** 4812000 -> "4,812.000 g". */
export function formatGrams(mg: Milligrams): string {
  if (!Number.isSafeInteger(mg) || mg < 0) throw new RangeError('Weight must be a non-negative whole number of mg');
  const grams = Math.trunc(mg / 1000);
  const rest = (mg % 1000).toString().padStart(3, '0');
  return `${groupIndian(grams.toString())}.${rest} g`;
}
