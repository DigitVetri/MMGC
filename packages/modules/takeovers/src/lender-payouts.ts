// Stage 5 contracts → owner: track B. Lender payouts (spec §4.4, §13.1): one per approved line, purpose TAKEOVER_LENDER, to the lender's verified account; Accounts pick the paying account; two people; KYC re-checked; overpay tolerance; the check opens / adds money at risk in its transaction.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';

/** takeover.pay.prepare — assertKycVerifiedForPayout, assertSourceAvailable, takeover.paymentModes, cut-off (takeover.operations), overpayAllowed. */
export async function prepareLenderPayout(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ payoutId: string }> {
  return notImplemented5('b', 'prepareLenderPayout');
}

/** takeover.pay.check — payout PAID → TAKEOVER_PAYOUT posting → line paid → openMoneyAtRiskInTx / addMoneyAtRiskInTx → items → audit last. */
export async function checkLenderPayout(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ payoutId: string; ledgerTransactionId: string; moneyAtRiskId: string }> {
  return notImplemented5('b', 'checkLenderPayout');
}

/** takeover.pay.prepare — with a reason (the switch from an unavailable account). */
export async function cancelLenderPayout(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ payoutId: string }> {
  return notImplemented5('b', 'cancelLenderPayout');
}

/** takeover.pay.prepare — the lender confirmed the money arrived (DV 5.084). */
export async function recordLenderConfirmation(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ lenderLoanId: string }> {
  return notImplemented5('b', 'recordLenderConfirmation');
}

/** takeover.pay.check — reversal posting + takeover_payout_failures; money at risk stays open; OH told (DV 5.087). */
export async function recordTransferFailure(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ failureId: string; reversalTransactionId: string }> {
  return notImplemented5('b', 'recordTransferFailure');
}
