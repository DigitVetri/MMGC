import { divHalfUp, type Paise } from './money';

/** Outstanding ÷ collateral value, in basis points (141% = 14100). */
export function computeLtvBps(outstanding: Paise, collateralValue: Paise): number | null {
  if (collateralValue <= 0n) return null;
  return Number(divHalfUp(outstanding * 10_000n, collateralValue));
}
