// Stage 5 contracts → owner: track B. Money at risk (PDF §7.2): the in-transaction writers (lock order: … takeover → lender lines → money at risk …) and the reads.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx, Tx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { MoneyAtRiskTile, MoneyAtRiskView, OpenMoneyAtRisk } from './types';

/** in the payout check (or the opening confirm) transaction; OPENED event. */
export async function openMoneyAtRiskInTx(_tx: Tx, _actor: Actor | null, _input: { takeoverId: string; payoutId: string | null; amountPaise: bigint; openedAt: Date; kind: 'TAKEOVER' | 'FUNDED_TAKEOVER' }): Promise<{ moneyAtRiskId: string }> {
  return notImplemented5('b', 'openMoneyAtRiskInTx');
}

/** AMOUNT_ADDED for the next lender. */
export async function addMoneyAtRiskInTx(_tx: Tx, _actor: Actor, _input: { takeoverId: string; payoutId: string; amountPaise: bigint }): Promise<{ moneyAtRiskId: string }> {
  return notImplemented5('b', 'addMoneyAtRiskInTx');
}

/** in the final conversion / repayment transaction; CLOSED event; the takeover CLOSED; items closed (DB checks the gold at COMMIT). */
export async function closeMoneyAtRiskInTx(_tx: Tx, _actor: Actor, _input: { takeoverId: string; conversionId: string | null; repaymentId: string | null }): Promise<{ moneyAtRiskId: string }> {
  return notImplemented5('b', 'closeMoneyAtRiskInTx');
}

/** LOSS_APPROVED event; IN_RECOVERY (never closed by a loss). */
export async function markMoneyAtRiskInRecoveryInTx(_tx: Tx, _actor: Actor, _input: { takeoverId: string; lossRequestId: string }): Promise<{ moneyAtRiskId: string }> {
  return notImplemented5('b', 'markMoneyAtRiskInRecoveryInTx');
}

/** Stage 7 treasury / forecast read (no actor: a system read). */
export async function openMoneyAtRisk(_db: DbOrTx, _asOf: Date): Promise<OpenMoneyAtRisk> {
  return notImplemented5('b', 'openMoneyAtRisk');
}

/** moneyAtRisk.view (raisers their own — DV 5.115). */
export async function listMoneyAtRisk(_db: DbOrTx, _actor: Actor, _filter: { ageGroup?: 0 | 1 | 2 | 3; status?: string }, _now?: Date): Promise<MoneyAtRiskView[]> {
  return notImplemented5('b', 'listMoneyAtRisk');
}

/** moneyAtRisk.view — the home MoneyAtRiskCard (Stage 6 moves it to the dashboard). */
export async function moneyAtRiskTile(_db: DbOrTx, _actor: Actor, _now?: Date): Promise<MoneyAtRiskTile> {
  return notImplemented5('b', 'moneyAtRiskTile');
}
