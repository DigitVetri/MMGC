// Owner: 3b track B. Top-up posting — pure, balanced. Replace the body, keep the signature.
import { notImplemented3b, type LedgerTransactionDraft } from '@mmgc/domain';
import type { LoanPostingContext } from './posting-rules-payment';

/**
 * A top-up payout: DR loan principal for the top-up / CR the payout's source account for the net paid, CR interest
 * receivable (and penal receivable) for interest taken from it (DEDUCT_FROM_TOPUP). kind TOPUP, source payout.
 */
export interface TopUpPostingInput extends LoanPostingContext {
  payoutId: string;
  topUpPaise: bigint;
  interestDeductedPaise: bigint;
  penalDeductedPaise: bigint;
  sourceAccountCode: string;
}
export function postTopUp(_input: TopUpPostingInput): LedgerTransactionDraft {
  return notImplemented3b('b', 'postTopUp');
}
