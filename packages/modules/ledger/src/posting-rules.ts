// Owner: 3a track D. Posting rules as code (spec §2.6): pure functions from a business event to a balanced draft.
import { accountCode, type LedgerEntryDraft, type LedgerTransactionDraft } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import type { DisbursalPostingInput, OpeningBalancePostingInput } from './types';

/**
 * Gold-loan disbursal: DR loan principal receivable (accountCode.loanPrincipal(concernCode, loanType), loanId set)
 * / CR the payout's source account (cash or bank). kind DISBURSAL, source { type: 'payout', id: payoutId }.
 * 3b adds postPayment, postInterestCharge, postPenalCharge …
 */
export function postDisbursal(input: DisbursalPostingInput): LedgerTransactionDraft {
  if (input.amountPaise <= 0n) throw new ValidationError('A disbursal must be for more than zero.');
  const line = (code: string, side: 'DR' | 'CR'): LedgerEntryDraft => ({
    accountCode: code, side, amountPaise: input.amountPaise, loanId: input.loanId, memo: null,
  });
  return {
    kind: 'DISBURSAL',
    businessDate: input.businessDate,
    narration: `Loan ${input.subHead} disbursed`,
    branchId: input.branchId,
    concernId: input.concernId,
    loanId: input.loanId,
    source: { type: 'payout', id: input.payoutId },
    entries: [line(accountCode.loanPrincipal(input.concernCode, input.loanType), 'DR'), line(input.sourceAccountCode, 'CR')],
  };
}

/**
 * Owner: track D. An imported loan's opening balance (Stage 2 OPENING_BALANCE loan event): DR loan principal
 * (accountCode.loanPrincipal) for principalPaise and DR interest receivable (accountCode.interestReceivable) for
 * interestPaise (lines with 0 are left out; both 0 → ValidationError-worthy, caller skips) / CR opening equity
 * (accountCode.openingEquity(concernCode), kind OTHER, type EQUITY) for the sum. kind OPENING_BALANCE,
 * businessDate = the as-of date, source { type: 'loan_event', id: loanEventId }, loanId on every line.
 */
export function postOpeningBalance(input: OpeningBalancePostingInput): LedgerTransactionDraft {
  if (input.principalPaise < 0n || input.interestPaise < 0n) throw new ValidationError('An opening balance cannot be negative.');
  const total = input.principalPaise + input.interestPaise;
  if (total === 0n) throw new ValidationError('This loan has nothing to post: its opening principal and interest are both zero.');
  const line = (code: string, side: 'DR' | 'CR', amountPaise: bigint): LedgerEntryDraft => ({
    accountCode: code, side, amountPaise, loanId: input.loanId, memo: null,
  });
  const entries: LedgerEntryDraft[] = [];
  if (input.principalPaise > 0n) entries.push(line(accountCode.loanPrincipal(input.concernCode, input.loanType), 'DR', input.principalPaise));
  if (input.interestPaise > 0n) entries.push(line(accountCode.interestReceivable(input.concernCode, input.loanType), 'DR', input.interestPaise));
  entries.push(line(accountCode.openingEquity(input.concernCode), 'CR', total));
  return {
    kind: 'OPENING_BALANCE',
    businessDate: input.businessDate,
    narration: `Opening balance of imported loan ${input.subHead}`,
    branchId: input.branchId,
    concernId: input.concernId,
    loanId: input.loanId,
    source: { type: 'loan_event', id: input.loanEventId },
    entries,
  };
}
