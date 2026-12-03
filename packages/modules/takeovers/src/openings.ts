// Stage 5 contracts → owner: track E. Takeovers running at go-live (S5-Q4): Accounts record, the OH confirms (two people); confirm creates the takeover, its lines and money at risk from the real paid date.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { OpeningRow } from './types';

/** takeover.opening.record. */
export async function recordOpeningTakeover(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ openingId: string }> {
  return notImplemented5('e', 'recordOpeningTakeover');
}

/** takeover.opening.confirm. */
export async function confirmOpeningTakeover(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ takeoverId: string; moneyAtRiskId: string }> {
  return notImplemented5('e', 'confirmOpeningTakeover');
}

/** takeover.opening.confirm. */
export async function rejectOpeningTakeover(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ openingId: string }> {
  return notImplemented5('e', 'rejectOpeningTakeover');
}

/** takeover.opening.record / confirm. */
export async function listOpeningTakeovers(_db: DbOrTx, _actor: Actor): Promise<OpeningRow[]> {
  return notImplemented5('e', 'listOpeningTakeovers');
}
