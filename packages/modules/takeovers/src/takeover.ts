// Stage 5 contracts → owner: track A. The takeover case (spec §4.1): raise, lender lines, submit (snapshot copied — buildSettingsSnapshot), resubmit, cancel, read.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { TakeoverListRow, TakeoverView } from './types';

/** takeover.raise — KYC hard block (assertKycVerifiedForPayout), takeover.eligibility, takeover.moneyLimits, one open per customer. */
export async function startTakeover(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ takeoverId: string; ref: string }> {
  return notImplemented5('a', 'startTakeover');
}

/** takeover.raise — DRAFT only; duplicate open lender loan no. refused (DB unique). */
export async function addLenderLoan(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ lenderLoanId: string; lineNo: number }> {
  return notImplemented5('a', 'addLenderLoan');
}

/** takeover.raise — DRAFT only. */
export async function updateLenderLoan(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ lenderLoanId: string }> {
  return notImplemented5('a', 'updateLenderLoan');
}

/** takeover.raise — DRAFT only. */
export async function removeLenderLoan(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<void> {
  return notImplemented5('a', 'removeLenderLoan');
}

/** takeover.raise — snapshot + estimate copied, TAKEOVER / TAKEOVER_FUNDING request raised (raiseRequest) in one transaction. */
export async function submitTakeover(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ takeoverId: string; requestId: string }> {
  return notImplemented5('a', 'submitTakeover');
}

/** takeover.raise — after RETURNED: the takeover is DRAFT again, edited, submitted (snapshot copied again). */
export async function resubmitTakeover(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ takeoverId: string; requestId: string }> {
  return notImplemented5('a', 'resubmitTakeover');
}

/** takeover.cancel — the raiser (own case) or the OH, before any payment, with a reason (DV 5.077). */
export async function cancelTakeover(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ takeoverId: string }> {
  return notImplemented5('a', 'cancelTakeover');
}

/** takeover.view — branch-scoped; raisers see their own (DV 5.115). */
export async function getTakeover(_db: DbOrTx, _actor: Actor, _takeoverId: string): Promise<TakeoverView> {
  return notImplemented5('a', 'getTakeover');
}

/** takeover.view. */
export async function listTakeovers(_db: DbOrTx, _actor: Actor, _filter: { status?: string; mine?: boolean; page?: number }): Promise<{ rows: TakeoverListRow[]; total: number }> {
  return notImplemented5('a', 'listTakeovers');
}
