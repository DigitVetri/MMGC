// Owner: 3b track C. Closure and part-release postings — pure, balanced. Replace the bodies, keep the signatures.
// The money of a closing or a part release comes in by its PAYMENT (A's posting, interest recognised first as the
// difference — 3a M-7), so these postings only clear what is left on the loan's interest receivable after it: a
// rounding difference between the statement and the receivable (AM-17 (3)). Nothing else, and never interest income
// (AM-17 (4): no recognition at an event that settles nothing).
import { ValidationError } from '@mmgc/platform';
import { accountCode, type LedgerEntryDraft, type LedgerTransactionDraft } from '@mmgc/domain';
import type { LoanPostingContext } from './posting-rules-payment';

/**
 * A closure: the money came in by PAYMENT postings (A); the closure clears what is left — e.g. a minimum-days top-up
 * recognised (via postInterestRecognition) or a rounding difference — and returns null when nothing is left to post.
 * kind CLOSURE, source { type: 'loan_event', id: closureEventId }.
 */
export interface ClosurePostingInput extends LoanPostingContext {
  closureEventId: string;
  /** Rounding left on the receivables after the settling payments (signed; 0 = nothing). */
  roundingPaise: bigint;
  roundingAccountCode: string | null;
}
export function postClosure(input: ClosurePostingInput): LedgerTransactionDraft | null {
  return clearInterestReceivable(input, 'CLOSURE', { type: 'loan_event', id: input.closureEventId }, `Loan ${input.subHead} closed: rounding left on the interest receivable cleared`);
}

/** A part release moves no money by itself (its payment is a PAYMENT); null unless a rounding difference is cleared. */
export interface PartReleasePostingInput extends LoanPostingContext {
  partReleaseEventId: string;
  roundingPaise: bigint;
  roundingAccountCode: string | null;
}
export function postPartRelease(input: PartReleasePostingInput): LedgerTransactionDraft | null {
  return clearInterestReceivable(input, 'PART_RELEASE', { type: 'loan_event', id: input.partReleaseEventId }, `Loan ${input.subHead} part release: rounding left on the interest receivable cleared`);
}

/**
 * roundingPaise > 0: the receivable still holds that much (DR balance) → DR rounding / CR interest receivable.
 * roundingPaise < 0: the receivable is short (CR balance) → DR interest receivable / CR rounding. 0 → null.
 */
function clearInterestReceivable(
  input: LoanPostingContext & { roundingPaise: bigint; roundingAccountCode: string | null },
  kind: 'CLOSURE' | 'PART_RELEASE', source: { type: string; id: string }, narration: string,
): LedgerTransactionDraft | null {
  if (input.roundingPaise === 0n) return null;
  if (!input.roundingAccountCode) throw new ValidationError('A rounding account is needed to clear what is left on the loan.');
  const amountPaise = input.roundingPaise > 0n ? input.roundingPaise : -input.roundingPaise;
  const receivable = accountCode.interestReceivable(input.concernCode, input.loanType);
  const receivableLine: LedgerEntryDraft = {
    accountCode: receivable, side: input.roundingPaise > 0n ? 'CR' : 'DR', amountPaise, loanId: input.loanId, memo: 'Rounding cleared',
  };
  const roundingLine: LedgerEntryDraft = {
    accountCode: input.roundingAccountCode, side: input.roundingPaise > 0n ? 'DR' : 'CR', amountPaise, loanId: input.loanId, memo: 'Rounding cleared',
  };
  return {
    kind, businessDate: input.businessDate, narration, branchId: input.branchId, concernId: input.concernId, loanId: input.loanId, source,
    entries: input.roundingPaise > 0n ? [roundingLine, receivableLine] : [receivableLine, roundingLine],
  };
}
