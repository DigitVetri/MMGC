// Owner: 3b track E. Non-gold EMI loans (PDF §7.8; spec §2.7): EMI_LOAN → chain → payout → bookEmiLoan (sub-head via nextLoanSubHead, schedule version 1, DISBURSAL event, posting); dues for A's counter; overdue list; foreclosure quote.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { notImplemented3b } from '@mmgc/domain';
import type { DbOrTx, Tx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import type { EmiOverdueRow, EmiScheduleView, LoanDues, PayoutCompletion, PayoutCompletionInput, PayoutTerms, RequestRecord } from './types-3b';
import type { EmiForeclosureQuote } from '@mmgc/domain';

/** emiLoan.request: raises EMI_LOAN (emiLoanRequestDataSchema; the scheme version must be an EMI config). */
export async function submitEmiLoan(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented3b('e', 'submitEmiLoan');
}

/** preparePayout for an EMI_LOAN: the principal (less broken-period interest when DEDUCT_FROM_DISBURSAL). */
export async function emiLoanPayoutTerms(_tx: Tx, _actor: Actor, _request: RequestRecord): Promise<PayoutTerms> {
  return notImplemented3b('e', 'emiLoanPayoutTerms');
}

/** checkPayout of an EMI_LOAN disbursal: the loan, schedule version 1, DISBURSAL event, posting, vehicle linked. */
export async function bookEmiLoan(_tx: Tx, _actor: Actor, _input: PayoutCompletionInput): Promise<PayoutCompletion> {
  return notImplemented3b('e', 'bookEmiLoan');
}

/** The dues provider of a non-gold loan (A's counter screen through loanDues). */
export async function emiLoanDues(_db: DbOrTx, _loanId: string, _asOf: string): Promise<LoanDues> {
  return notImplemented3b('e', 'emiLoanDues');
}

/** loans.view: the loan's current schedule with what is paid. */
export async function emiSchedule(_db: DbOrTx, _actor: Actor, _loanId: string): Promise<EmiScheduleView | null> {
  return notImplemented3b('e', 'emiSchedule');
}

/** loans.view: the foreclosure amount for `{ loanId, asOf? }` (read-only; FORECLOSURE_QUOTE outbox when printed). */
export async function quoteForeclosure(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<EmiForeclosureQuote> {
  return notImplemented3b('e', 'quoteForeclosure');
}

/** loans.view: EMI loans with overdue instalments (Stage 6 queues read it later). */
export async function listEmiOverdue(_db: DbOrTx, _actor: Actor, _query: { page?: number; pageSize?: number }): Promise<EmiOverdueRow[]> {
  return notImplemented3b('e', 'listEmiOverdue');
}

/** Worker job emi-overdue: emi.overdue items (idempotent per loan + instalment). */
export async function runEmiOverdue(_db: DbOrTx, _now?: Date): Promise<{ raised: number }> {
  return notImplemented3b('e', 'runEmiOverdue');
}
