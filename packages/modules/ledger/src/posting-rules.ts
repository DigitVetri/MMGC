// Owner: 3a track D. Posting rules as code (spec §2.6): pure functions from a business event to a balanced draft.
import { notImplemented3a, type LedgerTransactionDraft } from '@mmgc/domain';
import type { DisbursalPostingInput } from './types';

/**
 * Gold-loan disbursal: DR loan principal receivable (accountCode.loanPrincipal(concernCode, loanType), loanId set)
 * / CR the payout's source account (cash or bank). kind DISBURSAL, source { type: 'payout', id: payoutId }.
 * 3b adds postPayment, postInterestCharge, postPenalCharge …
 */
export function postDisbursal(_input: DisbursalPostingInput): LedgerTransactionDraft {
  return notImplemented3a('D', 'postDisbursal');
}
