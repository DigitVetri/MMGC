// Owner: 3b track C. Closing (spec §2.4; PDF §7.4): amount to the day (settlementQuote — minimum days, closing-only part
// months, scheme rounding), credit shown and never netted (plan §5.6), a counter action without a chain (open question
// C-1), the payment through A's postPaymentInTx planned on settlementQuote (AM-17 (1), (2)) and the CLOSURE in the same
// transaction. The lot is NOT released here — the RETURN_TO_CUSTOMER hand-over (Stage 4) releases it; a lot pledged
// out raises closing.pledgeReleaseNeeded for the Banker (Stage 7 brings the gold back).
// Services (db, actor, input: unknown) validate with parseInput; closeLoanInTx composes into the caller's transaction
// (B renewal, D purchase, E foreclosure). I6: callers run them inside gatedAction's transaction; the closure slip is an
// outbox row (document_jobs), never generated in the request.
import { z } from 'zod';
import { and, customerChecklistItems, customerEvents, documentJobs, eq, goldLots, inArray, loanEvents, loans, payments, type DbOrTx, type Tx } from '@mmgc/db';
import {
  CLOSING_RULES, CLOSURE_REASONS, PAYMENT_MODES, closurePayloadSchema, isIsoDate, paiseString, settlementQuote, servicingDues, todayIST,
  type Accrual, type LoanEventLike,
} from '@mmgc/domain';
import { ensureAccount, post, postClosure } from '@mmgc/ledger';
import {
  ConflictError, ValidationError, assertCan, createActionItem, getRequiredSetting, parseInput, recordAudit, toAuditJson, type Actor,
} from '@mmgc/platform';
import { accountCode } from '@mmgc/domain';
import { cancelOpenRequestsOfLoan } from '@mmgc/workflow';
import { loanDues } from './dues-provider';
import { postPaymentInTx } from './payments';
import { assertNoTopUpPayoutInFlight } from './servicing-state';
import { closeTopUpOffers } from './topup-renewal-shared';
import {
  customerCreditPaise, loadServicingLoan, loanSubledger, scopedServicingLoan, servicingOptionsOf, servicingScheme, shownDate, withEngine,
  type ServicingLoan,
  rupees,
} from './servicing-loan';
import type { CloseLoanInput, ClosedLoan, ClosingQuote } from './types-3b';

const isoDate = z.string().refine(isIsoDate, 'Choose a date');

/** The closure slip's outbox source (document_jobs): the CLOSURE loan event. */
export const CLOSURE_SLIP_SOURCE = 'loan_event';

/*
 * The rounding tolerance at a closing (a difference left on the interest receivable after the settling payment, cleared
 * to the concern's ROUNDING account; anything more refuses the closing for Accounts — never written off, never income)
 * is the MD's setting closing.roundingTolerancePaise (H: C's overnight ₹1 was a money rule not in the PDF).
 */

// ---------------------------------------------------------------- the quote

const quoteInput = z.object({ loanId: z.uuid('Choose a loan'), asOf: isoDate.optional() }).strict();

/** The quote plus what the close screen shows around it. */
export interface ClosingView {
  quote: ClosingQuote;
  /** settlementQuote's accrual, for the shared "explain" component. */
  accrual: Accrual;
  loan: { id: string; subHead: string; customerId: string; customerName: string; customerCid: string; status: string };
  lot: { id: string; lotNo: string; status: string; frozen: boolean } | null;
}

/** closing.request: the amount to close `{ loanId, asOf? }` today (read-only; valid on that day only — C-4 open). */
export async function quoteClosing(db: DbOrTx, actor: Actor, input: unknown): Promise<ClosingQuote> {
  return (await closingView(db, actor, input)).quote;
}

/** closing.request: the quote with its accrual (explain) and the lot's state, for /loans/[id]/close. */
export async function closingView(db: DbOrTx, actor: Actor, input: unknown): Promise<ClosingView> {
  assertCan(actor, 'closing.request');
  const v = parseInput(quoteInput, input);
  const today = todayIST();
  const asOf = v.asOf ?? today;
  if (asOf !== today) throw new ValidationError('A closing amount is worked out for today only: it changes every day.');
  const loan = await scopedServicingLoan(db, actor, v.loanId, 'closing.request');
  return viewOf(db, loan, asOf);
}

/**
 * closing.request: the loan's sub-head when it is CLOSED (in the person's scope), else null — the close page shows
 * "Loan … is closed" after its own closing re-renders it (the closing action refreshes the page).
 */
export async function closedLoanSubHead(db: DbOrTx, actor: Actor, loanId: string): Promise<string | null> {
  assertCan(actor, 'closing.request');
  if (!z.uuid().safeParse(loanId).success) return null;
  try {
    const loan = await scopedServicingLoan(db, actor, loanId, 'closing.request');
    return loan.status === 'CLOSED' ? loan.subHead : null;
  } catch {
    return null;
  }
}

async function lotOf(db: DbOrTx, lotId: string | null) {
  if (!lotId) return null;
  const [lot] = await db.select({ id: goldLots.id, lotNo: goldLots.lotNo, status: goldLots.status, frozen: goldLots.frozen })
    .from(goldLots).where(eq(goldLots.id, lotId));
  return lot ?? null;
}

async function viewOf(db: DbOrTx, loan: ServicingLoan, asOf: string): Promise<ClosingView> {
  if (loan.status === 'CLOSED') throw new ConflictError(`Loan ${loan.subHead} is already closed.`);
  if (loan.status !== 'OPEN') throw new ValidationError(`Loan ${loan.subHead} is under review and cannot be closed yet.`);
  if (loan.type !== 'GOLD') {
    throw new ValidationError(`Loan ${loan.subHead} is an EMI loan: close it with its foreclosure quote on the loan page.`);
  }
  const scheme = await servicingScheme(db, loan);
  const opts = servicingOptionsOf(loan);
  const credit = await customerCreditPaise(db, loan.customerId, loan.concernId);
  const q = withEngine(() => settlementQuote(loan.events, scheme, asOf, { customerCreditPaise: credit }, opts));
  const lot = await lotOf(db, loan.goldLotId);
  const explain = [
    `Principal still owed: ${rupees(q.principalPaise)}`,
    `Interest to ${shownDate(asOf)}: ${rupees(q.interestDuePaise)}`
      + (q.minimumDaysPaise > 0n ? ` (includes ${rupees(q.minimumDaysPaise)} because the scheme charges a minimum number of days)` : ''),
    `Penal: ${rupees(q.penalDuePaise)}`,
    `To pay today to close the loan: ${rupees(q.amountToPayPaise)}`,
    ...(credit > 0n
      ? [`The customer has ${rupees(credit)} of credit. It is not taken off this amount: using it needs an approved credit adjustment first.`]
      : []),
    ...(lot?.status === 'PLEDGED_OUT' ? ['The gold is pledged out: the loan can be closed, but the gold is handed back only after the Banker brings it back.'] : []),
    ...(lot?.frozen ? [`Lot ${lot.lotNo} is frozen: the loan can be closed, but the gold is handed back only after an MD approves its unfreeze.`] : []),
  ];
  return {
    quote: {
      loanId: loan.id, subHead: loan.subHead, asOf, principalPaise: q.principalPaise, interestPaise: q.interestDuePaise, penalPaise: q.penalDuePaise,
      feesPaise: 0n, minimumDaysPaise: q.minimumDaysPaise, totalPaise: q.amountToPayPaise, creditPaise: credit,
      lotPledged: lot?.status === 'PLEDGED_OUT', explain,
    },
    accrual: q.accrual,
    loan: { id: loan.id, subHead: loan.subHead, customerId: loan.customerId, customerName: loan.customerName, customerCid: loan.customerCid, status: loan.status },
    lot,
  };
}

// ---------------------------------------------------------------- the counter action

const closeInput = z.object({
  loanId: z.uuid('Choose a loan'),
  /** The amount the person was shown (refused when it moved since — e.g. a payment in between). */
  expectedTotalPaise: paiseString,
  mode: z.enum(PAYMENT_MODES, 'Choose how the customer pays'),
  reference: z.string().trim().max(60).nullable().default(null),
  proofDocumentId: z.uuid().nullable().default(null),
  /** H: UPI / bank — the MMGC bank account the money came into (needed when MMGC has more than one). */
  receivingAccountId: z.uuid('Choose MMGC’s bank account').nullable().default(null),
}).strict();

/**
 * closing.request: the counter action `{ loanId, expectedTotalPaise, mode, reference, proofDocumentId }` — ONE
 * transaction: the loan locked, today's settlementQuote (refused when it is not the amount shown), the payment of
 * exactly that split through A's postPaymentInTx (AM-17: planned on settlementQuote, never an ordinary payment), then
 * closeLoanInTx (CLOSURE). With nothing to pay (credit adjusted in first), no payment is written.
 */
export async function closeLoan(db: DbOrTx, actor: Actor, input: unknown): Promise<ClosedLoan> {
  assertCan(actor, 'closing.request');
  const v = parseInput(closeInput, input);
  return db.transaction(async (tx) => {
    const loan = await scopedServicingLoan(tx, actor, v.loanId, 'closing.request', { lock: true });
    const asOf = todayIST();
    const { quote } = await viewOf(tx, loan, asOf);
    if (quote.totalPaise !== BigInt(v.expectedTotalPaise)) {
      throw new ConflictError(`The amount to close loan ${loan.subHead} is now ${rupees(quote.totalPaise)} (it changed since it was shown). Check it with the customer and try again.`);
    }
    const paymentIds: string[] = [];
    if (quote.totalPaise > 0n) {
      const p = await postPaymentInTx(tx, actor, {
        loanId: loan.id, amountPaise: quote.totalPaise.toString(), mode: v.mode, reference: v.reference, proofDocumentId: v.proofDocumentId,
        businessDate: asOf, excessChoice: null, settlement: true, receivingAccountId: v.receivingAccountId,
        expectedSplit: {
          interestPaise: quote.interestPaise.toString(), penalPaise: quote.penalPaise.toString(), principalPaise: quote.principalPaise.toString(),
          feesPaise: '0', excessPaise: '0',
        },
      });
      paymentIds.push(p.paymentId);
    }
    return closeLoanInTx(tx, actor, {
      loanId: loan.id, asOf, reason: 'CLOSURE', closingRules: 'APPLY', adjustmentEventIds: [], paymentIds, requestId: null,
    });
  });
}

// ---------------------------------------------------------------- closeLoanInTx (B, D, E call it)

const closeInTxSchema = z.object({
  loanId: z.uuid(),
  asOf: isoDate,
  reason: z.enum(CLOSURE_REASONS),
  closingRules: z.enum(CLOSING_RULES),
  adjustmentEventIds: z.array(z.uuid()),
  paymentIds: z.array(z.uuid()),
  requestId: z.uuid().nullable(),
}).strict().superRefine((v, ctx) => {
  if (v.reason !== 'RENEWAL' && v.closingRules !== 'APPLY') {
    ctx.addIssue({ code: 'custom', path: ['closingRules'], message: 'A closure or a purchase always follows the closing rules' });
  }
  // Stage 6 · E2: a recovery sale has no request (the recovery case and its sale name it).
  if ((v.reason === 'CLOSURE' || v.reason === 'RECOVERY_SALE') !== (v.requestId === null)) {
    ctx.addIssue({ code: 'custom', path: ['requestId'], message: 'A renewal or a purchase names its request; a closure at the counter or a recovery sale has none' });
  }
});

/**
 * Closes a loan inside the caller's transaction (CLOSURE / RENEWAL / PURCHASE — B and D call it): refuses unless what
 * is owed on asOf is 0 after the given payments and adjustments (D: an ADJUSTMENT_IN PURCHASE_SETTLEMENT — AM-5); CLOSURE event; loan CLOSED; documents checklist "with customer"
 * (CLOSURE); closure slip outbox; the lot stays UNDER_LOAN where it is (RENEWAL re-points it, PURCHASE moves it to
 * stock — the callers' lot changes). Lock order: loans (ascending id) → gold lot → customer credit → counters → audit.
 *
 * A loan with no gold lot (an EMI loan, track E's foreclosure) closes the same way: "owed" is its dues provider's
 * outstanding (E's emiLoanDues), and `lotId` is null.
 * The CLOSURE posting (reason CLOSURE only — a renewal's and a purchase's callers post their own) clears a rounding
 * difference left on the interest receivable (below ₹1); any other difference between the books and the figures
 * refuses the closing.
 */
export async function closeLoanInTx(tx: Tx, actor: Actor, input: CloseLoanInput): Promise<ClosedLoan> {
  const parsed = closeInTxSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? 'The closing details are not complete.');
  const v = parsed.data;
  const loan = await loadServicingLoan(tx, v.loanId, { lock: true });
  if (loan.status === 'CLOSED') throw new ConflictError(`Loan ${loan.subHead} is already closed.`);
  await assertNoTopUpPayoutInFlight(tx, loan.id); // M2 C-7
  if (loan.status !== 'OPEN') throw new ValidationError(`Loan ${loan.subHead} is under review and cannot be closed yet.`);
  if (v.asOf > todayIST()) throw new ValidationError('A loan cannot be closed on a future date.');
  const last = loan.events.at(-1);
  if (!last) throw new ValidationError(`Loan ${loan.subHead} has no events, so it cannot be closed.`);
  if (last.eventDate > v.asOf) throw new ValidationError(`Loan ${loan.subHead} has an event after ${shownDate(v.asOf)}, so it cannot be closed on that day.`);
  await assertSettledBy(tx, loan, v.asOf, v.paymentIds, v.adjustmentEventIds);

  const payload = closurePayloadSchema.parse({ reason: v.reason, closingRules: v.closingRules, paymentIds: v.paymentIds, adjustmentEventIds: v.adjustmentEventIds });
  const closure: LoanEventLike = { seq: last.seq + 1, kind: 'CLOSURE', eventDate: v.asOf, principalPaise: 0n, interestPaise: 0n, payload };
  const owed = await owedAfterClosure(tx, loan, closure, v.asOf);
  if (owed !== 0n) {
    throw new ValidationError(
      owed > 0n
        ? `Loan ${loan.subHead} still owes ${rupees(owed)} on ${shownDate(v.asOf)}. Take the payment that settles it first.`
        : `Loan ${loan.subHead} would be overpaid by ${rupees(-owed)} on ${shownDate(v.asOf)}. Check the payment before closing.`,
    );
  }

  // Ledger (CLOSURE only): the books must match the figures before the loan is closed. A renewal's and a purchase's
  // callers post their own closing postings and check the books after them (m-C2 / m-D2: assertBooksClear).
  let roundingPaise = 0n;
  if (v.reason === 'CLOSURE') {
    const sub = await loanSubledger(tx, loan);
    // H: the rounding tolerance is the MD's setting (required, no default). Final review m-C1: read only when there is a
    // difference to clear — a closing whose books are exactly 0 never waits for it.
    const tolerance = sub.interestReceivablePaise === 0n ? 0n : BigInt(await getRequiredSetting(tx, 'closing.roundingTolerancePaise'));
    if (sub.principalPaise !== 0n || sub.penalReceivablePaise !== 0n || sub.feeReceivablePaise !== 0n
      || sub.interestReceivablePaise > tolerance || sub.interestReceivablePaise < -tolerance) {
      throw new ConflictError(booksMessage(loan.subHead, sub));
    }
    roundingPaise = sub.interestReceivablePaise;
  }

  const [ev] = await tx.insert(loanEvents).values({
    loanId: loan.id, seq: closure.seq, kind: 'CLOSURE', eventDate: v.asOf, principalPaise: 0n, interestPaise: 0n, payload, createdBy: actor.staffId,
  }).returning({ id: loanEvents.id });
  const closureEventId = ev!.id;
  await tx.update(loans).set({ status: 'CLOSED' }).where(eq(loans.id, loan.id));
  // Final review m-C4: a part release or top-up still waiting for a decision can never be carried out now — cancelled
  // with the closing (a payout already prepared for one refuses the closing instead).
  await cancelOpenRequestsOfLoan(tx, actor, {
    loanId: loan.id, types: ['LOAN_PART_RELEASE', 'LOAN_TOPUP'], reason: `Loan ${loan.subHead} was closed.`, exceptRequestId: v.requestId,
  });
  await closeTopUpOffers(tx, loan.id, actor.staffId); // M2 m-B1: a closed loan is offered no top-up

  let ledgerTransactionId: string | null = null;
  if (roundingPaise !== 0n) {
    const roundingCode = accountCode.rounding(loan.concernCode);
    await ensureAccount(tx, { code: roundingCode, name: `${loan.concernCode} — rounding`, type: 'EXPENSE', kind: 'ROUNDING', concernId: loan.concernId });
    const draft = postClosure({
      loanId: loan.id, subHead: loan.subHead, concernId: loan.concernId, concernCode: loan.concernCode, loanType: loan.type, branchId: loan.branchId,
      businessDate: v.asOf, closureEventId, roundingPaise, roundingAccountCode: roundingCode,
    });
    if (draft) ledgerTransactionId = (await post(tx, actor, draft)).transactionId;
  }

  const lot = await lotOf(tx, loan.goldLotId);
  if (v.reason === 'CLOSURE') {
    // The documents kept for the loan go back to the customer with it (spec §2.4).
    await tx.update(customerChecklistItems).set({ status: 'WITH_CUSTOMER', markedBy: actor.staffId, markedAt: new Date() })
      .where(and(eq(customerChecklistItems.loanId, loan.id), eq(customerChecklistItems.status, 'WITH_US')));
  }
  await tx.insert(customerEvents).values({
    customerId: loan.customerId, kind: 'LOAN_CLOSED', actorStaffId: actor.staffId, entityType: 'loan', entityId: loan.id,
    summary: toAuditJson({ subHead: loan.subHead, reason: v.reason, closureDate: v.asOf }) as Record<string, unknown>,
  });
  let documentJobId: string | null = null;
  if (v.reason === 'CLOSURE') {
    const [job] = await tx.insert(documentJobs).values({
      kind: 'CLOSURE_SLIP', sourceType: CLOSURE_SLIP_SOURCE, sourceId: closureEventId, loanId: loan.id, customerId: loan.customerId,
    }).returning({ id: documentJobs.id });
    documentJobId = job!.id;
  }
  if (lot && lot.status === 'PLEDGED_OUT' && v.reason !== 'RENEWAL') await raisePledgeReleaseNeeded(tx, loan, lot);
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'loan.closed', entityType: 'loan', entityId: loan.id,
    after: {
      subHead: loan.subHead, reason: v.reason, closingRules: v.closingRules, closureDate: v.asOf, closureEventId, paymentIds: v.paymentIds,
      adjustmentEventIds: v.adjustmentEventIds, requestId: v.requestId, ledgerTransactionId, lotId: loan.goldLotId, documentJobId,
    },
    ip: actor.ip,
  });
  return { loanId: loan.id, closureEventId, ledgerTransactionId, lotId: loan.goldLotId, documentJobId };
}

function booksMessage(subHead: string, sub: Awaited<ReturnType<typeof loanSubledger>>): string {
  return `The books of loan ${subHead} do not match its figures (left: principal ${rupees(sub.principalPaise)}, interest ${rupees(sub.interestReceivablePaise)}, penal ${rupees(sub.penalReceivablePaise)}`
    + `${sub.feeReceivablePaise !== 0n ? `, charges ${rupees(sub.feeReceivablePaise)}` : ''}). Ask Accounts to check before closing.`;
}

/**
 * Final review m-C2 / m-D2: after a caller's own closing posting (a purchase's GOLD_PURCHASE, a renewal's), the closed
 * loan's books must be exactly 0 — principal, interest, penal and charges receivable — or nothing is written.
 */
export async function assertBooksClear(tx: DbOrTx, loan: { id: string; subHead: string; concernCode: string; type: ServicingLoan['type'] }): Promise<void> {
  const sub = await loanSubledger(tx, loan);
  if (sub.principalPaise !== 0n || sub.interestReceivablePaise !== 0n || sub.penalReceivablePaise !== 0n || sub.feeReceivablePaise !== 0n) {
    throw new ConflictError(booksMessage(loan.subHead, sub));
  }
}

/** The payments and adjustments the caller says settled the loan are this loan's, on the closing day, and live. */
async function assertSettledBy(tx: Tx, loan: ServicingLoan, asOf: string, paymentIds: readonly string[], adjustmentEventIds: readonly string[]) {
  if (paymentIds.length) {
    const rows = await tx.select({ id: payments.id }).from(payments)
      .where(and(inArray(payments.id, [...paymentIds]), eq(payments.loanId, loan.id), eq(payments.businessDate, asOf)));
    const live = await tx.select({ id: payments.id, reversedAt: payments.reversedAt }).from(payments).where(inArray(payments.id, [...paymentIds]));
    if (rows.length !== new Set(paymentIds).size || live.some((p) => p.reversedAt !== null)) {
      throw new ValidationError(`The payment that settles loan ${loan.subHead} must be a live payment of this loan on ${shownDate(asOf)}.`);
    }
  }
  if (adjustmentEventIds.length) {
    const ids = new Set(adjustmentEventIds);
    const found = loan.events.filter((e) => e.id !== undefined && ids.has(e.id) && e.kind === 'ADJUSTMENT_IN' && e.eventDate === asOf);
    if (found.length !== ids.size) {
      throw new ValidationError(`The adjustment that settles loan ${loan.subHead} must be an adjustment of this loan on ${shownDate(asOf)}.`);
    }
  }
}

/** What the loan still owes after `closure` (signed; 0 = settled). Gold: the engine; other loans: their dues provider. */
async function owedAfterClosure(tx: Tx, loan: ServicingLoan, closure: LoanEventLike, asOf: string): Promise<bigint> {
  if (loan.type !== 'GOLD') return (await loanDues(tx, loan.id, asOf)).totalOutstandingPaise;
  const scheme = await servicingScheme(tx, loan);
  const opts = servicingOptionsOf(loan);
  return withEngine(() => servicingDues([...loan.events, closure], scheme, asOf, opts)).totalPaise;
}

/** PDF §7.4 / plan §5.14: the gold is pledged out — the Banker must bring it back before the hand-back (Stage 7). */
async function raisePledgeReleaseNeeded(tx: DbOrTx, loan: ServicingLoan, lot: { id: string; lotNo: string }) {
  await createActionItem(tx, {
    kind: 'closing.pledgeReleaseNeeded', assigneeRole: 'BANKER', branchId: loan.branchId, entityType: 'gold_lot', entityId: lot.id,
    href: `/loans/${loan.id}/hand-back`, params: { subHead: loan.subHead, lotNo: lot.lotNo }, dedupeKey: pledgeReleaseKey(lot.id),
  });
  // Stage 7 · B: the pledge raises and links its release (PDF §7.4) — registered by @mmgc/funding.
  if (pledgedLotClosingHook) await pledgedLotClosingHook(tx as Tx, { lotId: lot.id, loanId: loan.id, subHead: loan.subHead });
}

type PledgedLotClosingHook = (tx: Tx, input: { lotId: string; loanId: string; subHead: string }) => Promise<void>;
let pledgedLotClosingHook: PledgedLotClosingHook | null = null;
/** Stage 7 · B: what happens to a pledge when a customer closes a loan whose gold is pledged out. */
export function registerPledgedLotClosingHook(fn: PledgedLotClosingHook): void {
  pledgedLotClosingHook = fn;
}

export const pledgeReleaseKey = (lotId: string): string => `closing.pledgeReleaseNeeded:${lotId}`;
export { raisePledgeReleaseNeeded };

// The slips' data for A's document worker (closing-documents.ts).
export { closingDocumentData, type ClosingDocumentJob } from './closing-documents';
