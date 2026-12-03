// Stage 5 contracts → owner: track A. Estimate, money-at-risk preview, funding snapshot (spec §4.3): domain takeoverEstimate + 3a eligibilityForSchemes + lending fundingSnapshot (show only).
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { EstimateView } from './types';

/** takeover.view — while takeover.estimate is unset: estimate null with the setting's message. */
export async function estimateTakeover(_db: DbOrTx, _actor: Actor, _takeoverId: string): Promise<EstimateView> {
  return notImplemented5('a', 'estimateTakeover');
}
