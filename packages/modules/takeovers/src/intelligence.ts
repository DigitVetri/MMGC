// Stage 5 contracts → owner: track E. Takeover intelligence (PDF §11.6; DV 5.141, 5.145, 5.175) — MDs and OH (DV 5.146).
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { IntelligenceReport } from './types';

/** takeover.intelligence.view. */
export async function takeoverIntelligence(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<IntelligenceReport> {
  return notImplemented5('e', 'takeoverIntelligence');
}
