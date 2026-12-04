// Stage 7 · E — treasury settings (PDF §11.1–§11.2; spec §2.8–§2.9). All REQUIRED (an MD sets them; no default).
import { z } from 'zod';

const paise = z.string().regex(/^(0|[1-9][0-9]{0,14})$/, 'Enter the amount');
const bps = z.number().int().min(0).max(10000);

/** funding.reserves — money always kept aside: in MMGC's bank accounts together, and in each branch's cash. */
export const fundingReservesSchema = z.object({ bankMinPaise: paise, cashPerBranchMinPaise: paise }).strict();
export type FundingReserves = z.infer<typeof fundingReservesSchema>;

/**
 * funding.checkScope — which approvals the funding check covers besides takeovers (always, PDF §11.2): request types
 * that pay money out, from an amount up.
 */
export const fundingCheckScopeSchema = z.object({ types: z.array(z.string().min(1)).max(40), minPaise: paise }).strict();
export type FundingCheckScope = z.infer<typeof fundingCheckScopeSchema>;

/** funding.ownCapital — the MDs' own money in the business and what it costs a year (null = no cost set). */
export const fundingOwnCapitalSchema = z.object({ amountPaise: paise, costBpsPerYear: bps.nullable() }).strict();

/** Request types the funding check always covers (PDF §11.2: takeovers and funded takeovers). */
export const FUNDING_CHECK_ALWAYS = ['TAKEOVER', 'TAKEOVER_FUNDING'] as const;

/** Available today (DV 7.254): usable bank + IPM + this branch's cash, less reserves, prepared payouts and live earmarks. */
export function availableToday(p: { bankPaise: bigint; ipmPaise: bigint; branchCashPaise: bigint; reserves: FundingReserves; preparedPayoutsPaise: bigint; earmarkedPaise: bigint }): bigint {
  return p.bankPaise + p.ipmPaise + p.branchCashPaise - BigInt(p.reserves.bankMinPaise) - BigInt(p.reserves.cashPerBranchMinPaise) - p.preparedPayoutsPaise - p.earmarkedPaise;
}
