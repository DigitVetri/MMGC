// Stage 5 contracts → owner: track E. Excel export (write-excel-file), audited, no PII beyond the screen.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';

/** takeover.intelligence.view. */
export async function exportTakeoverIntelligence(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ fileName: string; bytes: Uint8Array }> {
  return notImplemented5('e', 'exportTakeoverIntelligence');
}
