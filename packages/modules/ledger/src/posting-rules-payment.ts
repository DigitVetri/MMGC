// Owner: 3b track A. Posting rules of payments, interest recognition, customer credit and refunds — pure functions to a
// balanced draft (isBalanced). Replace the bodies, keep the signatures (s3b-contracts-report.md appendix).
import { notImplemented3b, type LedgerTransactionDraft, type LoanType, type PaymentMode } from '@mmgc/domain';

/** Where a loan's postings go (accountCode dimensions) — every 3b posting rule takes it. */
export interface LoanPostingContext {
  loanId: string;
  subHead: string;
  concernId: string;
  concernCode: string;
  loanType: LoanType;
  branchId: string;
  /** YYYY-MM-DD (IST). */
  businessDate: string;
}

/**
 * A counter payment: DR the receiving account (cash of the branch / bank) for the amount; CR principal, interest
 * receivable, penal receivable, fee receivable per the split, and customer payable for an excess held as credit.
 * kind PAYMENT, source { type: 'payment', id: paymentId }.
 */
export interface PaymentPostingInput extends LoanPostingContext {
  paymentId: string;
  receiptNo: string;
  mode: PaymentMode;
  /** accountCode.cash(branchCode) or accountCode.bank(id). */
  receivingAccountCode: string;
  interestPaise: bigint;
  penalPaise: bigint;
  principalPaise: bigint;
  feesPaise: bigint;
  /** Held as customer credit (CR customer payable); 0 when none. */
  creditPaise: bigint;
}
export function postPayment(_input: PaymentPostingInput): LedgerTransactionDraft {
  return notImplemented3b('a', 'postPayment');
}

/**
 * Interest (and penal) recognised up to an event: the DIFFERENCE interestToRecognise(engine interest, receivable so far)
 * — never the pending figure again (3a money M-7). DR interest receivable / CR interest income (INTEREST_CHARGE), DR
 * penal receivable / CR penal income (PENAL_CHARGE); null when there is nothing to recognise. Source { type, id } =
 * the event or month-end run that recognised it.
 */
export interface InterestRecognitionInput extends LoanPostingContext {
  interestPaise: bigint;
  penalPaise: bigint;
  source: { type: string; id: string };
}
export function postInterestRecognition(_input: InterestRecognitionInput): LedgerTransactionDraft[] {
  return notImplemented3b('a', 'postInterestRecognition');
}

/** Customer credit applied to a loan (an approved CREDIT_ADJUSTMENT): DR customer payable / CR the loan's buckets per the split. */
export interface CreditAdjustmentPostingInput extends LoanPostingContext {
  requestId: string;
  interestPaise: bigint;
  penalPaise: bigint;
  principalPaise: bigint;
  feesPaise: bigint;
}
export function postCreditAdjustment(_input: CreditAdjustmentPostingInput): LedgerTransactionDraft {
  return notImplemented3b('a', 'postCreditAdjustment');
}

/** A refund of customer credit (REFUND payout): DR customer payable / CR the payout's source account. kind REFUND, source payout. */
export interface RefundPostingInput {
  concernId: string;
  concernCode: string;
  branchId: string;
  businessDate: string;
  payoutId: string;
  amountPaise: bigint;
  sourceAccountCode: string;
}
export function postRefund(_input: RefundPostingInput): LedgerTransactionDraft {
  return notImplemented3b('a', 'postRefund');
}
