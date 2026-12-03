// Stage 5 contracts → owner: track D. Takeover funding (PDF §7.3): refused while takeoverFunding.enabled is off / unset.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { FundingRow } from './types';

/** takeoverFunding.manage — new lender (is_new_lender, ACTIVE), charge snapshot (fundingChargeSplit), expected amount / date. */
export async function startFunding(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ fundingId: string }> {
  return notImplemented5('d', 'startFunding');
}

/** takeoverFunding.manage — per takeoverFunding.commitment. */
export async function recordCommitment(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ fundingId: string }> {
  return notImplemented5('d', 'recordCommitment');
}

/** takeoverFunding.manage (MD where takeoverFunding.lateHandling says). */
export async function decideLateFunding(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ fundingId: string; status: string }> {
  return notImplemented5('d', 'decideLateFunding');
}

/** takeover.view. */
export async function listFundings(_db: DbOrTx, _actor: Actor, _filter: { status?: string }): Promise<FundingRow[]> {
  return notImplemented5('d', 'listFundings');
}
