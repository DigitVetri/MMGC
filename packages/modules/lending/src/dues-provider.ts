// Stage 3b contracts: the loan dues provider by loan type (plan §2) — so A's one counter payment screen works for every
// loan: GOLD → the servicing engine (servicing-state goldServicingDues: servicingDues / settlementQuote — one
// derivation), UNSECURED / BIKE / CAR → E's EMI dues (emiLoanDues / allocateEmiPayment). Wired at H (3b integration).
import { eq, loans, type DbOrTx } from '@mmgc/db';
import { allocateEmiPayment, explainEmiAllocation, type EmiAllocationBucket, type EmiDues, type LoanType } from '@mmgc/domain';
import { NotFoundError } from '@mmgc/platform';
import { emiLoanDues } from './emi-loans';
import { goldServicingDues, planGoldPayment } from './servicing-state';
import type { LoanDues, PaymentSplitPlan } from './types-3b';

/** A gold loan's dues from its events and pinned scheme version (the servicing engine's servicingDues). */
export async function goldLoanDues(db: DbOrTx, loanId: string, asOf: string): Promise<LoanDues> {
  return goldServicingDues(db, loanId, asOf);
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

const EMI_BUCKETS: readonly EmiAllocationBucket[] = ['FEES', 'INTEREST', 'PRINCIPAL'];

/**
 * How `amountPaise` would be split over `dues` in its allocation order, with the excess. Pure.
 * - Gold: the engine's paymentPlan (servicing-state planGoldPayment). An excess needs the customer's choice (MMGC 1.2),
 *   so a gold plan with an excess and no choice has no lines and says so (the counter asks; payments.ts passes it).
 * - EMI: E's allocateEmiPayment over the dues' DUE amounts (charges, interest, principal of the instalments due —
 *   principal not yet due is never taken by an ordinary payment; above every due is the excess).
 */
export function planPayment(dues: LoanDues, amountPaise: bigint): PaymentSplitPlan {
  if (dues.loanType === 'GOLD') return planGoldPayment(dues, amountPaise, null).split;
  const of = (b: string) => dues.due.find((x) => x.bucket === b)?.paise ?? 0n;
  const emi = { feesPaise: of('FEES'), interestDuePaise: of('INTEREST'), principalDuePaise: of('PRINCIPAL') } as EmiDues;
  const order = dues.allocationOrder.filter((b): b is EmiAllocationBucket => (EMI_BUCKETS as readonly string[]).includes(b));
  const a = allocateEmiPayment(amountPaise, emi, order);
  return { lines: a.lines.map((l) => ({ bucket: l.bucket, paise: l.paise })), excessPaise: a.excessPaise, explain: explainEmiAllocation(a) };
}
