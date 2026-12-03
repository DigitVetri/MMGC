// Stage 5 contracts → owner: track B. The one-screen approval summary (spec §4.4): customer, KYC, lines, estimate per scheme, money at risk, funding snapshot, warnings.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { ApprovalSummary } from './types';

/** requests.approve.oh / requests.approve.md (the step's permission). */
export async function takeoverApprovalSummary(_db: DbOrTx, _actor: Actor, _requestId: string): Promise<ApprovalSummary> {
  return notImplemented5('b', 'takeoverApprovalSummary');
}

/** the deciding step's permission — per-line approve / reject at the final approval (DV 5.074); amounts never changed (send back instead). */
export async function decideTakeoverLines(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ approved: number; rejected: number }> {
  return notImplemented5('b', 'decideTakeoverLines');
}
