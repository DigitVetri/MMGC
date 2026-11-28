// Owner: 3a track E. Deterministic formatting for PDFs (no Intl/locale data, so a re-render is byte-for-byte stable).
import { formatBps, formatGrams, formatINR, isIsoDate, type PayoutMode, type PurityTestMethod } from '@mmgc/domain';

/** Printed where a value is not available. */
export const NONE = '—';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** '2026-11-28' → '28 Nov 2026'. */
export function pdfDate(iso: string): string {
  if (!isIsoDate(iso)) throw new RangeError(`Not a date: ${iso}`);
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]!} ${y}`;
}

/** A moment in India time: '28 Nov 2026, 14:05 IST'. */
export function pdfDateTime(at: Date): string {
  const ist = new Date(at.getTime() + 330 * 60_000);
  const iso = ist.toISOString();
  return `${pdfDate(iso.slice(0, 10))}, ${iso.slice(11, 16)} IST`;
}

/** ₹2,81,000.00 — documents always show paise. */
export const pdfMoney = (paise: bigint): string => formatINR(paise, { paise: 'always' });

/** 4,812.000 g */
export const pdfGrams = (mg: number): string => formatGrams(mg);

export const pdfPercent = (bps: number): string => formatBps(bps);

export const TEST_METHOD_LABEL: Record<PurityTestMethod, string> = {
  TOUCHSTONE: 'Touchstone', XRF: 'XRF', ACID: 'Acid test', OTHER: 'Other',
};

export const PAYOUT_MODE_LABEL: Record<PayoutMode, string> = { CASH: 'Cash', BANK: 'Bank transfer', UPI: 'UPI' };
