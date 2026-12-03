// Stage 5 contracts → owner: track C. Gap below the payoff (takeover.shortfall).
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';

/** takeover.convert — TAKEOVER_EXCEPTION kind SHORTFALL. */
export async function requestShortfallException(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented5('c', 'requestShortfallException');
}
