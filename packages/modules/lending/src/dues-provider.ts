// Stage 3b contracts: the loan dues provider by loan type (plan §2) — so A's one counter payment screen works for every
// loan: GOLD → the servicing engine (contracts part 2: servicingDues / settlementQuote / paymentPlan in @mmgc/domain,
// mapped here when the engine lands), UNSECURED / BIKE / CAR → E's EMI dues (emiLoanDues / allocateEmiPayment).
import { eq, loans, type DbOrTx } from '@mmgc/db';
import type { LoanType } from '@mmgc/domain';
import { NotFoundError } from '@mmgc/platform';
import { emiLoanDues } from './emi-loans';
import type { LoanDues, PaymentSplitPlan } from './types-3b';

/** Contracts part 2 (the servicing engine, branch s3b-engine) fills these two in when it is merged. */
const notYetEngine = (fn: string): never => {
  throw new Error(`not implemented: 3b-engine (${fn})`);
};

/** A gold loan's dues from its events and pinned scheme version (servicingDues; settlementQuote for `outstanding`). */
export async function goldLoanDues(_db: DbOrTx, _loanId: string, _asOf: string): Promise<LoanDues> {
  return notYetEngine('goldLoanDues');
}

/** The dues provider of a loan type. */
export function duesProviderFor(loanType: LoanType): (db: DbOrTx, loanId: string, asOf: string) => Promise<LoanDues> {
  return loanType === 'GOLD' ? goldLoanDues : emiLoanDues;
}

/** What `loanId` owes on `asOf`, from the provider of its loan type. */
export async function loanDues(db: DbOrTx, loanId: string, asOf: string): Promise<LoanDues> {
  const [l] = await db.select({ type: loans.type }).from(loans).where(eq(loans.id, loanId));
  if (!l) throw new NotFoundError('This loan was not found.');
  return duesProviderFor(l.type)(db, loanId, asOf);
}

/**
 * How `amountPaise` would be split over `dues` in its allocation order (gold: the engine's paymentPlan; EMI: E's
 * allocateEmiPayment), with the excess. Pure.
 */
export function planPayment(_dues: LoanDues, _amountPaise: bigint): PaymentSplitPlan {
  return notYetEngine('planPayment');
}
