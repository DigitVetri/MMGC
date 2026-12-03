// Stage 5 contracts → owner: track C. Back-out after payment (takeover.backOut, S5-Q1).
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { ConversionResult } from './types';

/** takeover.backOut. */
export async function recordBackOut(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ takeoverId: string }> {
  return notImplemented5('c', 'recordBackOut');
}

/** takeover.backOut — the customer repays: CUSTOMER_REPAID conversion + RETURN_TO_CUSTOMER hand-over; closes money at risk. */
export async function recordBackOutRepayment(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<ConversionResult> {
  return notImplemented5('c', 'recordBackOutRepayment');
}
