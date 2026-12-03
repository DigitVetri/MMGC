// Stage 5 contracts → owner: track C. Re-appraisal (3a appraisal on the takeover lot; DV 5.116, 5.117).
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';

/** takeover.convert. */
export async function startReappraisal(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ appraisalId: string }> {
  return notImplemented5('c', 'startReappraisal');
}
