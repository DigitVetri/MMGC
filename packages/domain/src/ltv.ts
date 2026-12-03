import { z } from 'zod';
import { divHalfUp, type Paise } from './money';

export const LTV_BANDS = ['SAFE', 'WATCH', 'HIGH', 'CRITICAL', 'HIGH_CRITICAL'] as const;
export type LtvBand = (typeof LTV_BANDS)[number];

const bps = z.number().int().min(1).max(100_000);

export const ltvBandsSchema = z
  .object({ safeBelowBps: bps, watchBelowBps: bps, highBelowBps: bps, criticalBelowBps: bps })
  .refine((b) => b.safeBelowBps < b.watchBelowBps && b.watchBelowBps < b.highBelowBps && b.highBelowBps < b.criticalBelowBps, {
    message: 'Bands must increase: Safe < Watch < High < Critical',
  });
export type LtvBands = z.infer<typeof ltvBandsSchema>;

/** Outstanding ÷ collateral value, in basis points (141% = 14100). */
export function computeLtvBps(outstanding: Paise, collateralValue: Paise): number | null {
  if (collateralValue <= 0n) return null;
  return Number(divHalfUp(outstanding * 10_000n, collateralValue));
}

export function ltvBandFor(ltvBps: number, bands: LtvBands): LtvBand {
  if (ltvBps < bands.safeBelowBps) return 'SAFE';
  if (ltvBps < bands.watchBelowBps) return 'WATCH';
  if (ltvBps < bands.highBelowBps) return 'HIGH';
  if (ltvBps < bands.criticalBelowBps) return 'CRITICAL';
  return 'HIGH_CRITICAL';
}
