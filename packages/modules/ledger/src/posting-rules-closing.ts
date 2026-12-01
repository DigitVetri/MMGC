// Owner: 3b track C. Closure and part-release postings — pure, balanced. Replace the bodies, keep the signatures.
import { notImplemented3b, type LedgerTransactionDraft } from '@mmgc/domain';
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
export function postClosure(_input: ClosurePostingInput): LedgerTransactionDraft | null {
  return notImplemented3b('c', 'postClosure');
}

/** A part release moves no money by itself (its payment is a PAYMENT); null unless a rounding difference is cleared. */
export interface PartReleasePostingInput extends LoanPostingContext {
  partReleaseEventId: string;
  roundingPaise: bigint;
  roundingAccountCode: string | null;
}
export function postPartRelease(_input: PartReleasePostingInput): LedgerTransactionDraft | null {
  return notImplemented3b('c', 'postPartRelease');
}
