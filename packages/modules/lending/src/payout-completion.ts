// Stage 3b contracts: the payout purpose dispatcher (plan §2). preparePayout asks payoutTermsFor what a request's payout
// pays; checkPayout keeps every check it has, then completePayout dispatches by purpose + request type:
// LOAN_DISBURSAL + GOLD_LOAN → bookGoldLoan (the 3a booking, with the lot-photo choice moved here) · LOAN_DISBURSAL +
// EMI_LOAN → E bookEmiLoan · TOPUP → B completeTopUp · GOLD_PURCHASE → D completePurchase · REFUND → A completeRefund.
import { asc, customers, eq, jewels, type Tx } from '@mmgc/db';
import { goldLoanRequestDataSchema } from '@mmgc/domain';
import { NO_FINAL_AGREEMENT_MESSAGE, agreementForBooking } from '@mmgc/pdf';
import { ValidationError, type Actor } from '@mmgc/platform';
import { requestTypeEntry } from '@mmgc/workflow';
import { bookGoldLoan } from './booking';
import { completeRefund, refundPayoutTerms } from './credit';
import { bookEmiLoan, emiLoanPayoutTerms } from './emi-loans';
import { completePurchase, purchasePayoutTerms } from './purchase';
import { completeTopUp, topUpPayoutTerms } from './topup';
import type { PayoutCompletion, PayoutCompletionInput, PayoutTerms, RequestRecord } from './types-3b';

/**
 * What the payout of request `r` pays (preparePayout). The purpose must be the type's (registry); GOLD_LOAN keeps its 3a
 * checks (a FINAL complete agreement, decision Q4 / 6.2; the request data readable); 3b types ask their track.
 */
export async function payoutTermsFor(tx: Tx, actor: Actor, r: RequestRecord): Promise<PayoutTerms> {
  const entry = requestTypeEntry(r.type);
  if (!entry.payoutPurpose) throw new ValidationError('This request has no payout.');
  switch (r.type) {
    case 'GOLD_LOAN': {
      // Re-check N-3 (decision Q4): no money leaves for a loan that could not be booked — booking needs a FINAL agreement
      // (customer's language, else English), so the payout is refused already here, with booking's message.
      const [cust] = await tx.select({ language: customers.preferredLanguage }).from(customers).where(eq(customers.id, r.customerId));
      if (!(await agreementForBooking(tx, cust?.language ?? 'en'))) throw new ValidationError(NO_FINAL_AGREEMENT_MESSAGE);
      const data = goldLoanRequestDataSchema.safeParse(r.data);
      if (!data.success || r.amountPaise == null) throw new ValidationError('This request’s details could not be read.');
      return { amountPaise: r.amountPaise, loanId: null, concernId: data.data.concernId };
    }
    case 'LOAN_TOPUP': return topUpPayoutTerms(tx, actor, r);
    case 'GOLD_PURCHASE': return purchasePayoutTerms(tx, actor, r);
    case 'EMI_LOAN': return emiLoanPayoutTerms(tx, actor, r);
    case 'CREDIT_REFUND': return refundPayoutTerms(tx, actor, r);
    default: throw new ValidationError('This request has no payout.');
  }
}

/**
 * Completes a checked payout inside checkPayout's transaction (after every check; before the payout is marked PAID and
 * the PAYOUT_CHECK step completed). Refuses a purpose that is not the request type's.
 */
export async function completePayout(tx: Tx, actor: Actor, input: PayoutCompletionInput): Promise<PayoutCompletion> {
  const { payout: p, request: r } = input;
  if (requestTypeEntry(r.type).payoutPurpose !== p.purpose) throw new ValidationError('This payout’s purpose does not match its request.');
  switch (r.type) {
    case 'GOLD_LOAN': {
      // Whole-lot reference photos: those taken at the counter for this payout (D-4, optional; checkPayout checked they are
      // this payout's), else the jewels' appraisal photos (Stage 4 adds hand-over photos of the lot).
      const counter = [...input.referencePhotoKeys];
      const photos = counter.length
        ? counter
        : r.appraisalId
          ? (await tx.select({ keys: jewels.photoKeys }).from(jewels).where(eq(jewels.appraisalId, r.appraisalId)).orderBy(asc(jewels.lineNo))).flatMap((j) => j.keys)
          : [];
      const booked = await bookGoldLoan(tx, actor, { requestId: r.id, payoutId: p.id, businessDate: input.businessDate, referencePhotoKeys: photos });
      return { kind: 'GOLD_LOAN_BOOKED', ...booked };
    }
    case 'EMI_LOAN': return bookEmiLoan(tx, actor, input);
    case 'LOAN_TOPUP': return completeTopUp(tx, actor, input);
    case 'GOLD_PURCHASE': return completePurchase(tx, actor, input);
    case 'CREDIT_REFUND': return completeRefund(tx, actor, input);
    default: throw new ValidationError('This request has no payout.');
  }
}

/** The booked gold loan of a completion (3a callers and tests); throws for any other kind. */
export function bookedGoldLoan(c: PayoutCompletion): Extract<PayoutCompletion, { kind: 'GOLD_LOAN_BOOKED' }> {
  if (c.kind !== 'GOLD_LOAN_BOOKED') throw new Error(`Expected a booked gold loan, got ${c.kind}`);
  return c;
}
