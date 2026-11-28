// Owner: 3a track D. Posting rules as code (spec §2.6): pure functions from a business event to a balanced draft.
import { notImplemented3a, type LedgerTransactionDraft } from '@mmgc/domain';
import type { DisbursalPostingInput, OpeningBalancePostingInput } from './types';

/**
 * Gold-loan disbursal: DR loan principal receivable (accountCode.loanPrincipal(concernCode, loanType), loanId set)
 * / CR the payout's source account (cash or bank). kind DISBURSAL, source { type: 'payout', id: payoutId }.
 * 3b adds postPayment, postInterestCharge, postPenalCharge …
 */
export function postDisbursal(_input: DisbursalPostingInput): LedgerTransactionDraft {
  return notImplemented3a('D', 'postDisbursal');
}

/**
 * Owner: track D. An imported loan's opening balance (Stage 2 OPENING_BALANCE loan event): DR loan principal
 * (accountCode.loanPrincipal) for principalPaise and DR interest receivable (accountCode.interestReceivable) for
 * interestPaise (lines with 0 are left out; both 0 → ValidationError-worthy, caller skips) / CR opening equity
 * (accountCode.openingEquity(concernCode), kind OTHER, type EQUITY) for the sum. kind OPENING_BALANCE,
 * businessDate = the as-of date, source { type: 'loan_event', id: loanEventId }, loanId on every line.
 */
export function postOpeningBalance(_input: OpeningBalancePostingInput): LedgerTransactionDraft {
  return notImplemented3a('D', 'postOpeningBalance');
}
