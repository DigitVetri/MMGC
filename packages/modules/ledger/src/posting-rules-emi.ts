// Owner: 3b track E. EMI loan postings — pure, balanced. Replace the bodies, keep the signatures.
import { notImplemented3b, type FeeChargeKind, type LedgerTransactionDraft } from '@mmgc/domain';
import type { LoanPostingContext } from './posting-rules-payment';

/**
 * An EMI loan disbursal: DR loan principal / CR the payout's source account (net of any broken-period interest
 * deducted, which is CR interest income). kind DISBURSAL, source payout.
 */
export interface EmiDisbursalPostingInput extends LoanPostingContext {
  payoutId: string;
  principalPaise: bigint;
  deductedInterestPaise: bigint;
  sourceAccountCode: string;
}
export function postEmiDisbursal(_input: EmiDisbursalPostingInput): LedgerTransactionDraft {
  return notImplemented3b('e', 'postEmiDisbursal');
}

/** An EMI charge (FEE_CHARGE event): DR fee receivable / CR fee income. kind FEE_CHARGE, source { type: 'loan_event', id }. */
export interface FeeChargePostingInput extends LoanPostingContext {
  loanEventId: string;
  fee: FeeChargeKind;
  amountPaise: bigint;
}
export function postFeeCharge(_input: FeeChargePostingInput): LedgerTransactionDraft {
  return notImplemented3b('e', 'postFeeCharge');
}
