// Stage 5 contracts → owner: track D. Repayments from the new lender (DV 5.164, 5.165): parts allowed, UTR unique; the final one closes money at risk.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';

/** takeoverFunding.repayment.record — TAKEOVER_FUNDING_REPAYMENT posting. */
export async function recordFundingRepayment(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ repaymentId: string; final: boolean; moneyAtRiskClosed: boolean }> {
  return notImplemented5('d', 'recordFundingRepayment');
}

/** takeoverFunding.repayment.record — a two-person payout to the customer. */
export async function refundFundingExcess(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ payoutId: string }> {
  return notImplemented5('d', 'refundFundingExcess');
}
