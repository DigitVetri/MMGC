// Stage 5 contracts → owner: track A. Enquiries that never reached approval (DV 5.143, 5.144).
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';

/** takeover.raise. */
export async function recordEnquiry(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ enquiryId: string }> {
  return notImplemented5('a', 'recordEnquiry');
}
