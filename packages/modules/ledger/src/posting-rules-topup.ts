// Owner: 3b track B. Top-up and renewal postings — pure, balanced. Replace the body, keep the signature.
import { accountCode, type LedgerEntryDraft, type LedgerTransactionDraft } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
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

/**
 * Provisional answer 1.3: the interest and penal due are taken from the top-up, so the customer receives the top-up less
 * them. The dues were recognised as income first (postInterestRecognition, the difference — 3a M-7), so taking them
 * clears the receivables; the principal grows by the whole top-up. Lines of zero are left out.
 */
export function postTopUp(input: TopUpPostingInput): LedgerTransactionDraft {
  if (input.topUpPaise <= 0n) throw new ValidationError('A top-up must be for more than zero.');
  if (input.interestDeductedPaise < 0n || input.penalDeductedPaise < 0n) throw new ValidationError('The interest and penal taken from a top-up cannot be negative.');
  const netPaise = input.topUpPaise - input.interestDeductedPaise - input.penalDeductedPaise;
  if (netPaise <= 0n) throw new ValidationError('A top-up must pay out more than the interest and penal taken from it.');
  const line = (code: string, side: 'DR' | 'CR', amountPaise: bigint): LedgerEntryDraft => ({ accountCode: code, side, amountPaise, loanId: input.loanId, memo: null });
  const entries: LedgerEntryDraft[] = [
    line(accountCode.loanPrincipal(input.concernCode, input.loanType), 'DR', input.topUpPaise),
    line(input.sourceAccountCode, 'CR', netPaise),
  ];
  if (input.interestDeductedPaise > 0n) entries.push(line(accountCode.interestReceivable(input.concernCode, input.loanType), 'CR', input.interestDeductedPaise));
  if (input.penalDeductedPaise > 0n) entries.push(line(accountCode.penalReceivable(input.concernCode, input.loanType), 'CR', input.penalDeductedPaise));
  return {
    kind: 'TOPUP', businessDate: input.businessDate, narration: `Loan ${input.subHead} topped up`, branchId: input.branchId,
    concernId: input.concernId, loanId: input.loanId, source: { type: 'payout', id: input.payoutId }, entries,
  };
}

/**
 * A renewal (provisional answers 1.5, 1.6): the interest, penal and any principal above the new scheme's eligibility were
 * paid first (A's PAYMENT on the old loan), so what is left is the carried principal. It moves from the old loan to the
 * new loan: DR loan principal (new loan) / CR loan principal (old loan) — the same account, two subledger lines. No money
 * moves; any extra principal is a separate top-up, never hidden here. kind RENEWAL, source the new loan's RENEWAL IN.
 * `loanId` / `subHead` of the context are the OLD loan's.
 */
export interface RenewalPostingInput extends LoanPostingContext {
  newLoanId: string;
  newSubHead: string;
  renewalInEventId: string;
  principalPaise: bigint;
}
export function postRenewal(input: RenewalPostingInput): LedgerTransactionDraft {
  if (input.principalPaise <= 0n) throw new ValidationError('A renewal must carry more than zero principal.');
  const code = accountCode.loanPrincipal(input.concernCode, input.loanType);
  return {
    kind: 'RENEWAL', businessDate: input.businessDate, narration: `Loan ${input.subHead} renewed as ${input.newSubHead}`, branchId: input.branchId,
    concernId: input.concernId, loanId: input.newLoanId, source: { type: 'loan_event', id: input.renewalInEventId },
    entries: [
      { accountCode: code, side: 'DR', amountPaise: input.principalPaise, loanId: input.newLoanId, memo: null },
      { accountCode: code, side: 'CR', amountPaise: input.principalPaise, loanId: input.loanId, memo: null },
    ],
  };
}
