// Stage 3b contracts: the payout purpose dispatcher (plan §2). preparePayout asks payoutTermsFor what a request's payout
// pays; checkPayout keeps every check it has, then completePayout dispatches by purpose + request type:
// LOAN_DISBURSAL + GOLD_LOAN → bookGoldLoan (the 3a booking, with the lot-photo choice moved here) · LOAN_DISBURSAL +
// EMI_LOAN → E bookEmiLoan · TOPUP → B completeTopUp · GOLD_PURCHASE → D completePurchase · REFUND → A completeRefund.
import { asc, customers, eq, jewels, type DbOrTx, type Tx } from '@mmgc/db';
import { emiLoanRequestDataSchema, goldLoanRequestDataSchema, todayIST, topUpRequestDataSchema } from '@mmgc/domain';
import { NO_FINAL_AGREEMENT_MESSAGE, agreementForBooking } from '@mmgc/pdf';
import { ValidationError, type Actor } from '@mmgc/platform';
import { requestTypeEntry, requestCustomerId } from '@mmgc/workflow';
import { bookGoldLoan } from './booking';
import { completeRefund, refundPayoutTerms } from './credit';
import { bookEmiLoan, emiLoanPayoutTerms, emiSchemeVersion, scheduleFor } from './emi-loans';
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
      const [cust] = await tx.select({ language: customers.preferredLanguage }).from(customers).where(eq(customers.id, requestCustomerId(r)));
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

export interface PayoutAmountPreview {
  amountPaise: bigint;
  deduction: { grossPaise: bigint; interestPaise: bigint; penalPaise: bigint } | null;
  amountProblem: string | null;
}

/**
 * M2 C-6: the amount a request's payout pays, for the prepare queue (read-only; no locks): a top-up pays the approved net
 * (top-up − interest − penal due, MMGC 1.3 — what topUpPayoutTerms records); an EMI loan pays the principal less the
 * broken-period interest the scheme deducts, as if paid out today (emiLoanPayoutTerms); every other type pays the
 * request's amount. Never the gross where the payout is net: Accounts sends what this shows.
 */
export async function payoutAmountPreview(
  db: DbOrTx, r: { type: string; amountPaise: bigint | null; data: unknown },
): Promise<PayoutAmountPreview> {
  const gross = r.amountPaise ?? 0n;
  if (r.type === 'LOAN_TOPUP') {
    const d = topUpRequestDataSchema.safeParse(r.data);
    if (!d.success) return { amountPaise: gross, deduction: null, amountProblem: 'This top-up request’s details could not be read.' };
    const interest = BigInt(d.data.settleInterestPaise);
    const penal = BigInt(d.data.settlePenalPaise);
    return {
      amountPaise: BigInt(d.data.netPayoutPaise), amountProblem: null,
      deduction: interest === 0n && penal === 0n ? null : { grossPaise: BigInt(d.data.amountPaise), interestPaise: interest, penalPaise: penal },
    };
  }
  if (r.type === 'EMI_LOAN') {
    const d = emiLoanRequestDataSchema.safeParse(r.data);
    if (!d.success) return { amountPaise: gross, deduction: null, amountProblem: 'This request’s details could not be read.' };
    try {
      const s = await emiSchemeVersion(db, d.data.schemeId, d.data.schemeVersion, d.data.loanType);
      const principal = BigInt(d.data.amountPaise);
      const sched = scheduleFor({ principalPaise: principal, disbursedOn: todayIST(), tenureMonths: d.data.tenureMonths, config: s.config });
      const interest = principal - sched.netDisbursalPaise;
      return { amountPaise: sched.netDisbursalPaise, amountProblem: null, deduction: interest === 0n ? null : { grossPaise: principal, interestPaise: interest, penalPaise: 0n } };
    } catch (e) {
      if (e instanceof ValidationError) return { amountPaise: gross, deduction: null, amountProblem: e.message };
      throw e;
    }
  }
  return { amountPaise: gross, deduction: null, amountProblem: null };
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
