// Owner: 3a track D (Payout + booking + ledger). Replace the bodies, keep the signatures.
import type { Db, DbOrTx } from '@mmgc/db';
import { notImplemented3a, type PayoutMode } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { BookedLoan, FundingCheck, PayoutRow } from './types-3a';

/** Stage 7 replaces this hook with the real funding check. */
export const noFundingCheck: FundingCheck = async () => ({ ok: true });

/**
 * Cash hard block (no override): a CASH payout at or above cash.limits.loanCashBlockAtPaise (read with
 * getSettingStrict — fails closed) throws ValidationError. The DB trigger payouts_cash_limit repeats the per-payout rule.
 */
export async function assertCashAllowed(_db: DbOrTx, _amountPaise: bigint, _mode: PayoutMode): Promise<void> {
  return notImplemented3a('D', 'assertCashAllowed');
}

/**
 * payout.prepare (Accounts): PreparePayoutInput for a request waiting on its PAYOUT_PREPARE step. Amount = the
 * request amount; purpose LOAN_DISBURSAL + beneficiary CUSTOMER for GOLD_LOAN; cash block (assertCashAllowed);
 * funding check hook; inserts payouts (PREPARED) and completes the step (completePayoutStep — which writes its
 * approvals row) in one transaction; audit 'payout.prepared'.
 */
export async function preparePayout(_db: Db, _actor: Actor, _input: unknown, _funding: FundingCheck = noFundingCheck): Promise<{ payoutId: string }> {
  return notImplemented3a('D', 'preparePayout');
}

/**
 * payout.check + loans.book: a different person than the preparer (service + DB CHECK + approvals differentFrom).
 * One transaction: assertCashAllowed again (the limit may have changed since prepare; the DB trigger re-checks at PAID
 * too) → payout checked → bookGoldLoan → payout PAID with loan + ledger transaction (BANK / UPI need the proof
 * document — DB CHECK payouts_proof) → completePayoutStep(PAYOUT_CHECK) → audit. PDFs are generated after commit
 * (generateLoanDocuments).
 */
export async function checkPayout(_db: Db, _actor: Actor, _input: unknown): Promise<BookedLoan> {
  return notImplemented3a('D', 'checkPayout');
}

/** CancelPayoutInput: a PREPARED payout is cancelled (reason); the request returns to PAYOUT_PREPARE. */
export async function cancelPayout(_db: Db, _actor: Actor, _input: unknown): Promise<void> {
  return notImplemented3a('D', 'cancelPayout');
}

/** payout.prepare or payout.check; waiting = PREPARED (to check) plus requests at PAYOUT_PREPARE. */
export async function listPayouts(_db: DbOrTx, _actor: Actor, _query: { status?: 'PREPARED' | 'PAID' | 'CANCELLED' }): Promise<PayoutRow[]> {
  return notImplemented3a('D', 'listPayouts');
}
