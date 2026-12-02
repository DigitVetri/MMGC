// Owner: Stage 4 track A. How the custody screens show weights, differences, IST dates and ages (pure; client-safe).
import { formatGrams, parseGramsStrict, todayIST } from '@mmgc/domain';

/** 10250 → "10.250 g". */
export const grams = (mg: number): string => formatGrams(mg);

/** A signed difference: −120 → "−0.120 g", 50 → "+0.050 g", 0 → "0.000 g". */
export function signedGrams(mg: number): string {
  if (mg === 0) return formatGrams(0);
  return `${mg < 0 ? '−' : '+'}${formatGrams(Math.abs(mg))}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IST_MS = 330 * 60_000;

/** "1 Dec 2026" (IST). */
export function istDay(at: Date): string {
  const [y, m, d] = todayIST(at).split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** "1 Dec 2026, 14:30" (IST, 24-hour). */
export function istDayTime(at: Date): string {
  const ist = new Date(at.getTime() + IST_MS);
  return `${istDay(at)}, ${String(ist.getUTCHours()).padStart(2, '0')}:${String(ist.getUTCMinutes()).padStart(2, '0')}`;
}

/** The message key and values for an age in minutes (custody.age.*): under an hour, under a day, then days. */
export function ageMessage(minutes: number): ['minutes', { n: number }] | ['hours', { h: number; m: number }] | ['days', { d: number; h: number }] {
  const n = Math.max(0, Math.floor(minutes));
  if (n < 60) return ['minutes', { n }];
  if (n < 24 * 60) return ['hours', { h: Math.floor(n / 60), m: n % 60 }];
  return ['days', { d: Math.floor(n / 1440), h: Math.floor((n % 1440) / 60) }];
}

/**
 * The live "difference vs reference" readout of a typed scale weight: null while the text is not a valid weight
 * (strict grams, up to 3 decimals). `freezes` mirrors the kernel: |difference| > tolerance freezes (both signs).
 */
export function liveDifference(text: string, referenceGrossMg: number, toleranceMg: number): { differenceMg: number; freezes: boolean } | null {
  if (!text.trim()) return null;
  let mg: number;
  try {
    mg = parseGramsStrict(text);
  } catch {
    return null;
  }
  if (mg <= 0) return null;
  const differenceMg = mg - referenceGrossMg;
  return { differenceMg, freezes: Math.abs(differenceMg) > toleranceMg };
}
