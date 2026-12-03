// Owner: 3b track A. Counter payments (spec §2.1): quote, post (one transaction: lock order loan → credit → counters → audit; cash block; interest recognition posting first, then the PAYMENT posting; event; receipt outbox), back-dated payments, reversal, receipts.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  and, customerCreditEntries, customerEvents, customers, desc, documentJobs, documents, eq, inArray, isNull, ledgerAccounts, ledgerTransactions,
  loanEvents, loans, payments, requests, sql, staff, counters, isUniqueViolation, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  EXCESS_CHOICES, PAYMENT_MODES, PAYMENT_REFERENCE_PATTERN, addDays, emiPaymentPayloadSchema, formatINR, formatReceiptNo, interestMonthEndSource,
  isIsoDate, normalisePaymentReference, paiseString, paymentBackdateRequestDataSchema, paymentEventFrom,
  paymentReversalRequestDataSchema, positivePaiseString, receiptCounterKey, todayIST,
  type ExcessChoice, type PaymentMode,
} from '@mmgc/domain';
import { ensureBranchCashAccount, ensureCustomerPayableAccount, ensureServicingAccounts, post, postPayment, reverse } from '@mmgc/ledger';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, branchScope, can, completeActionItemsByDedupeKey, createActionItem, deleteObjects, filesBucket,
  getRequiredSetting, getSettingStrict, parseInput, putObject, recordAudit, sniffDocumentMime, toAuditJson, type Actor,
} from '@mmgc/platform';
import { WITHDRAWN_APPROVAL_MESSAGE, closeToCompleteItem, raiseRequest } from '@mmgc/workflow';
import { duesProviderFor, planPayment } from './dues-provider';
import { closeEmiLoanIfRepaid, emiSettlementDues } from './emi-loans';

import { stripPhotoMetadata } from './photo-image';
import { dayLabel } from './appraisal';
import { WAIVER_MESSAGES, applyWaiverInTx, usableWaivers, waiverOfPayment } from './waivers';
import {
  SERVICING_MESSAGES, assertNoTopUpPayoutInFlight, assertServiceable, engine, goldDues, goldEngineState, liveEvents, loanDuesFromEngine, loanEventsOf,
  nextEventSeq, openingBalancePosted, planGoldPayment, postingContext, recogniseInterestInTx, servicingLoan, type ServicingLoan,
} from './servicing-state';
import type { LoanDues, PaymentQuote, PaymentSplitPlan, PostedPayment, ReceiptRow } from './types-3b';

const uuid = z.uuid();
type S3 = Parameters<typeof putObject>[0];
const isoDate = z.string().refine(isIsoDate, 'Pick a date');

/** Plain refusals of the counter (tests and the web read the same words). */
export const PAYMENT_MESSAGES = {
  splitMoved: 'What the loan owes changed since the amounts were shown (another payment or change was recorded). Check the split again and confirm.',
  fullPayoff:
    'This amount pays the whole loan off. Close the loan instead (Close loan), so the closing rules and the hand-back of the gold apply.',
  excessChoice: 'The amount is more than the loan owes. Ask the customer whether to keep the extra as credit or refund it, and choose one.',
  referenceUsed: 'This UTR / reference is already recorded on another payment. Check the reference the customer gave.',
  referenceNeeded: 'A UPI or bank payment needs its UTR / reference (6 to 40 letters, digits, / _ -).',
  referenceCash: 'A cash payment has no reference.',
  bankAccount: 'Choose the MMGC bank account the money came into.',
  noBankAccount: 'There is no MMGC bank account in the ledger yet. Ask Accounts to add it, then record UPI or bank payments.',
  future: 'A payment cannot be dated in the future.',
  backdateNeeded: 'A payment dated before today needs an approved back-dated payment request.',
  backdateNotApproved: 'This back-dated payment is not approved yet (or was already posted).',
  backdateMismatch: 'This payment is not the one the back-dated request approved (date, amount, mode or reference differ).',
  backdateMoved:
    'What the loan owed on that date changed since the back-dated payment was approved (a later change on the loan). Raise a new back-dated payment request.',
  proof: 'The payment proof was not uploaded for this loan by you. Upload it again.',
  /** Final review C-1: a back-dated payment is never slipped in before something recorded later (refuse, never re-allocate). */
  /** Final review I-17: reversing a payment never leaves later payments with splits made on it (refuse, never re-allocate). */
  reverseLater: 'Payments or changes were recorded on this loan after this payment. Reverse them first (the latest first), then this one.',
  /** Final review I-5: no service undoes a closing (its approval rule is a PO question), so the message says so. */
  reverseClosed: 'This loan is closed, and a closing cannot be undone in the system yet, so its payments cannot be reversed. Tell an MD.',
  /** Final review C-4: the jewels were released against this payment. */
  reverseReleased:
    'Jewels were released from this loan after this payment (part release). The payment cannot be reversed once the jewels are released: ask an MD what to do.',
  backdateLater: (date: string) =>
    `Payments or changes were recorded on this loan after ${date}. Reverse them first, post the back-dated payment, then record them again.`,
} as const;

const expectedSplitSchema = z.object({
  interestPaise: paiseString, penalPaise: paiseString, principalPaise: paiseString, feesPaise: paiseString, excessPaise: paiseString,
}).strict();

/** PostPaymentInput (types-3b) + the receiving bank account for UPI / BANK and the closing flag (both optional). */
const postPaymentSchema = z.object({
  loanId: uuid,
  amountPaise: positivePaiseString,
  mode: z.enum(PAYMENT_MODES, 'Choose how the customer paid'),
  reference: z.string().trim().max(60).nullable().optional(),
  proofDocumentId: uuid.nullable().optional(),
  businessDate: isoDate.optional(),
  backdateRequestId: uuid.nullable().optional(),
  excessChoice: z.enum(EXCESS_CHOICES).nullable().optional(),
  expectedSplit: expectedSplitSchema,
  /** UPI / BANK: the MMGC bank account (ledger BANK account id) the money came into; optional when there is only one. */
  receivingAccountId: uuid.nullable().optional(),
  /**
   * AM-17 (1): the closing payment is planned on settlementQuote dues (closing rules); the caller (C closeLoan, B a
   * renewal under oldLoanClosingRules APPLY) writes the CLOSURE in the same transaction. Default false: an ordinary
   * payment, which may not pay the whole loan off (AM-17 (2)).
   */
  settlement: z.boolean().optional(),
  /** Stage 6 · F: an approved WAIVER request of this loan, used with this payment (DV 6.200). */
  waiverRequestId: uuid.nullable().optional(),
}).strict();
type PostPaymentParsed = z.output<typeof postPaymentSchema>;

const quoteSchema = z.object({
  loanId: uuid,
  amountPaise: positivePaiseString,
  businessDate: isoDate.optional(),
  excessChoice: z.enum(EXCESS_CHOICES).nullable().optional(),
  settlement: z.boolean().optional(),
  /** Stage 6 · F: plan with this approved waiver of the loan (postPayment uses it with the payment). */
  waiverRequestId: uuid.nullable().optional(),
}).strict();

// ---------------------------------------------------------------- the plan (one place for every loan type)

interface CounterPlan {
  dues: LoanDues;
  split: PaymentSplitPlan;
  /** Every bucket as a paise figure (0 when the type has none). */
  buckets: { interestPaise: bigint; penalPaise: bigint; principalPaise: bigint; feesPaise: bigint; excessPaise: bigint };
  /** The excess needs the customer's choice and none was given (MMGC 1.2). */
  choiceNeeded: boolean;
  /** The plan pays every rupee of principal (AM-17 (2): only a settlement may). */
  paysOff: boolean;
  /** The PAYMENT event payload builder (gold: the engine's paymentEventFrom; EMI: emiPaymentPayloadSchema). */
  payload(paymentId: string, mode: PaymentMode): { payload: unknown; principalPaise: bigint; interestPaise: bigint };
}

const bucket = (split: PaymentSplitPlan, b: string) => split.lines.find((x) => x.bucket === b)?.paise ?? 0n;

/**
 * What `amount` pays on `l` as of `asOf`. Dues come from the loan type's provider (gold: the servicing engine through
 * servicing-state — the dues-provider's goldLoanDues stub is H's wiring; EMI: E's emiLoanDues + planPayment).
 */
async function counterPlan(
  db: DbOrTx, l: ServicingLoan, asOf: string, amountPaise: bigint, excessChoice: ExcessChoice | null, settlement: boolean, creditPaise: bigint,
  waiver: { requestId: string; interestPaise: bigint; penalPaise: bigint } | null = null,
): Promise<CounterPlan> {
  if (l.type === 'GOLD') {
    const s0 = await goldEngineState(db, l);
    // Stage 6 · F (quote only): the approved waiver as if written today, so the split shown is the one posted.
    const s = waiver === null ? s0 : {
      ...s0,
      events: [...s0.events, {
        id: randomUUID(), seq: (s0.events.at(-1)?.seq ?? 0) + 1, kind: 'WAIVER' as const, eventDate: asOf, principalPaise: 0n, interestPaise: waiver.interestPaise,
        payload: { requestId: waiver.requestId, paymentId: randomUUID(), interestPaise: waiver.interestPaise.toString(), penalPaise: waiver.penalPaise.toString() },
      }],
    };
    const d = goldDues(s, asOf, settlement ? 'SETTLEMENT' : 'ORDINARY', creditPaise);
    const dues = loanDuesFromEngine(l, d, s.order);
    const { plan, split } = engine(() => planGoldPayment(dues, amountPaise, excessChoice));
    const b = plan.ok
      ? { ...plan.split, feesPaise: 0n, excessPaise: plan.excessPaise }
      : { interestPaise: 0n, penalPaise: 0n, principalPaise: 0n, feesPaise: 0n, excessPaise: plan.excessPaise };
    return {
      dues, split, buckets: b, choiceNeeded: !plan.ok,
      paysOff: plan.ok && d.principalPaise > 0n && plan.split.principalPaise === d.principalPaise,
      payload: (paymentId, mode) => {
        if (!plan.ok) throw new ValidationError(PAYMENT_MESSAGES.excessChoice);
        return paymentEventFrom(plan, { paymentId, mode });
      },
    };
  }
  // Non-gold (EMI) loans: E's dues and allocation (never computed here). A settlement (foreclosure) is planned on the
  // foreclosure quote (AM-17 (1), as the gold closing payment is on settlementQuote).
  const dues = settlement ? await emiSettlementDues(db, l.id, asOf) : await duesProviderFor(l.type)(db, l.id, asOf);
  const split = planPayment(dues, amountPaise);
  const b = {
    interestPaise: bucket(split, 'INTEREST'), penalPaise: 0n, principalPaise: bucket(split, 'PRINCIPAL'), feesPaise: bucket(split, 'FEES'),
    excessPaise: split.excessPaise,
  };
  const choiceNeeded = split.excessPaise > 0n && excessChoice === null;
  return {
    // M2 C-5: an ordinary EMI payment never takes principal not yet due (allocateEmiPayment), so it never "pays off" the
    // loan early; paying the last instalment that fell due closes the loan (closeEmiLoanIfRepaid), no foreclosure.
    dues, split, buckets: b, choiceNeeded, paysOff: false,
    payload: (paymentId, mode) => {
      if (choiceNeeded) throw new ValidationError(PAYMENT_MESSAGES.excessChoice);
      const payload = emiPaymentPayloadSchema.parse({
        paymentId, mode, amountPaise: amountPaise.toString(),
        split: { feesPaise: b.feesPaise.toString(), interestPaise: b.interestPaise.toString(), principalPaise: b.principalPaise.toString() },
        excessPaise: b.excessPaise.toString(), excessHandling: b.excessPaise === 0n ? 'NONE' : excessChoice!,
      });
      return { payload, principalPaise: b.principalPaise, interestPaise: b.interestPaise };
    },
  };
}

/** The customer's credit in one concern (Σ entries). */
export async function creditBalance(db: DbOrTx, customerId: string, concernId: string): Promise<bigint> {
  const [r] = await db.select({ s: sql<string>`coalesce(sum(${customerCreditEntries.deltaPaise}), 0)` }).from(customerCreditEntries)
    .where(and(eq(customerCreditEntries.customerId, customerId), eq(customerCreditEntries.concernId, concernId)));
  return BigInt(r?.s ?? '0');
}

/** AM-8: every writer of customer_credit_entries takes this lock first (the DB's never-below-zero check takes it too). */
export async function lockCustomerCredit(tx: DbOrTx, customerId: string, concernId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`credit:${customerId}:${concernId}`}, 0))`);
}

async function cashBlockAt(db: DbOrTx): Promise<bigint> {
  return BigInt((await getSettingStrict(db, 'cash.limits')).receiptBlockAtPaise);
}

function assertLoanInScope(actor: Actor, l: ServicingLoan, p: 'payments.post' | 'loans.view' = 'payments.post'): void {
  if (!can(actor, p, { branchId: l.branchId })) throw new NotFoundError(SERVICING_MESSAGES.notFound);
}

async function assertReadyForMoney(db: DbOrTx, l: ServicingLoan): Promise<void> {
  assertServiceable(l);
  if (l.source === 'IMPORT' && !(await openingBalancePosted(db, l.id))) throw new ConflictError(SERVICING_MESSAGES.openingNotPosted);
}

/**
 * Final review C-1: a back-dated payment is planned on the dues as of its own date, which cannot see anything dated
 * later — so it is refused while the loan has any event in force (not reversed) dated after that date.
 */
async function assertNothingRecordedAfter(db: DbOrTx, l: ServicingLoan, businessDate: string): Promise<void> {
  if (liveEvents(await loanEventsOf(db, l.id)).some((e) => e.eventDate > businessDate)) {
    throw new ConflictError(PAYMENT_MESSAGES.backdateLater(dayLabel(businessDate)));
  }
}

/** Belt and braces (C-1): after a back-dated PAYMENT event is written, the loan must still be readable as of today. */
async function assertReadableToday(tx: Tx, l: ServicingLoan, today: string, businessDate: string): Promise<void> {
  try {
    if (l.type === 'GOLD') goldDues(await goldEngineState(tx, l), today, 'ORDINARY');
    else await duesProviderFor(l.type)(tx, l.id, today);
  } catch (e) {
    if (e instanceof ValidationError && e.message === SERVICING_MESSAGES.eventsUnreadable) throw new ConflictError(PAYMENT_MESSAGES.backdateLater(dayLabel(businessDate)));
    throw e;
  }
}

// ---------------------------------------------------------------- quote

/** payments.post: dues + the split plan + explain for `{ loanId, amountPaise, businessDate? }` (read-only). */
export async function quotePayment(db: DbOrTx, actor: Actor, input: unknown): Promise<PaymentQuote> {
  assertCan(actor, 'payments.post');
  const v = parseInput(quoteSchema, input);
  const l = await servicingLoan(db, v.loanId);
  assertLoanInScope(actor, l);
  await assertReadyForMoney(db, l);
  const businessDate = v.businessDate ?? todayIST();
  if (businessDate > todayIST()) throw new ValidationError(PAYMENT_MESSAGES.future);
  const creditPaise = await creditBalance(db, l.customerId, l.concernId);
  const waiver = v.waiverRequestId ? (await usableWaivers(db, actor, l.id)).find((w) => w.requestId === v.waiverRequestId) : null;
  if (v.waiverRequestId && !waiver) throw new ConflictError(WAIVER_MESSAGES.notUsable);
  const p = await counterPlan(db, l, businessDate, BigInt(v.amountPaise), v.excessChoice ?? null, v.settlement ?? false, creditPaise, waiver ?? null);
  const explain = [...p.split.explain];
  if (p.paysOff && !v.settlement) explain.push(PAYMENT_MESSAGES.fullPayoff);
  return {
    loanId: l.id, subHead: l.subHead, businessDate, dues: p.dues, plan: { ...p.split, explain }, cashBlockAtPaise: await cashBlockAt(db), creditPaise,
    paysOff: p.paysOff && !v.settlement,
  };
}

/** The quote's split as the form posts it back (expectedSplit), or null while the customer's choice is still needed. */
export function expectedSplitOf(q: PaymentQuote): z.input<typeof expectedSplitSchema> {
  return {
    interestPaise: bucket(q.plan, 'INTEREST').toString(), penalPaise: bucket(q.plan, 'PENAL').toString(),
    principalPaise: bucket(q.plan, 'PRINCIPAL').toString(), feesPaise: bucket(q.plan, 'FEES').toString(), excessPaise: q.plan.excessPaise.toString(),
  };
}

// ---------------------------------------------------------------- post

/** The MMGC account the money came into: the branch cash account, or the chosen (only) active bank account. */
async function receivingAccount(tx: DbOrTx, l: ServicingLoan, mode: PaymentMode, accountId: string | null | undefined): Promise<string> {
  if (mode === 'CASH') return (await ensureBranchCashAccount(tx, l.branchId)).code;
  const banks = await tx.select({ id: ledgerAccounts.id, code: ledgerAccounts.code }).from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.kind, 'BANK'), eq(ledgerAccounts.active, true)));
  if (accountId) {
    const b = banks.find((x) => x.id === accountId);
    if (!b) throw new ValidationError(PAYMENT_MESSAGES.bankAccount, { receivingAccountId: PAYMENT_MESSAGES.bankAccount });
    return b.code;
  }
  if (banks.length === 0) throw new ValidationError(PAYMENT_MESSAGES.noBankAccount);
  if (banks.length > 1) throw new ValidationError(PAYMENT_MESSAGES.bankAccount, { receivingAccountId: PAYMENT_MESSAGES.bankAccount });
  return banks[0]!.code;
}

/** Where a loan's payment proofs are stored; the prefix links a proof to its loan. */
export const paymentProofPrefix = (customerId: string, loanId: string) => `vault/customers/${customerId}/payment-proofs/${loanId}/`;

async function assertPaymentProof(
  tx: DbOrTx, actor: Actor, l: ServicingLoan, documentId: string, opts: { uploadedBy?: string } = {},
): Promise<void> {
  const [doc] = await tx.select({ type: documents.type, customerId: documents.customerId, s3Key: documents.s3Key, uploadedBy: documents.uploadedBy })
    .from(documents).where(eq(documents.id, documentId));
  const ok = doc && doc.type === 'PAYMENT_PROOF' && doc.customerId === l.customerId && doc.uploadedBy === (opts.uploadedBy ?? actor.staffId)
    && doc.s3Key.startsWith(paymentProofPrefix(l.customerId, l.id));
  if (!ok) throw new ValidationError(PAYMENT_MESSAGES.proof, { proofDocumentId: PAYMENT_MESSAGES.proof });
  const [used] = await tx.select({ id: payments.id }).from(payments).where(and(eq(payments.proofDocumentId, documentId), isNull(payments.reversedByRequestId)));
  if (used) throw new ValidationError(PAYMENT_MESSAGES.proof, { proofDocumentId: PAYMENT_MESSAGES.proof });
}

function referenceOf(mode: PaymentMode, raw: string | null | undefined): string | null {
  const ref = raw?.trim() ? normalisePaymentReference(raw) : null;
  if (mode === 'CASH') {
    if (ref) throw new ValidationError(PAYMENT_MESSAGES.referenceCash, { reference: PAYMENT_MESSAGES.referenceCash });
    return null;
  }
  if (!ref || !PAYMENT_REFERENCE_PATTERN.test(ref)) throw new ValidationError(PAYMENT_MESSAGES.referenceNeeded, { reference: PAYMENT_MESSAGES.referenceNeeded });
  return ref;
}

/** The approved PAYMENT_BACKDATE request of this payment (locked; AM-6: request before the loan). */
async function lockBackdateRequest(tx: Tx, v: PostPaymentParsed, reference: string | null) {
  const [r] = await tx.select().from(requests).where(eq(requests.id, v.backdateRequestId!)).for('update');
  if (!r || r.type !== 'PAYMENT_BACKDATE' || r.loanId !== v.loanId) throw new ValidationError(PAYMENT_MESSAGES.backdateNeeded);
  if (r.status !== 'COMPLETED') throw new ConflictError(PAYMENT_MESSAGES.backdateNotApproved);
  if (r.withdrawnAt) throw new ConflictError(WITHDRAWN_APPROVAL_MESSAGE);
  const d = paymentBackdateRequestDataSchema.safeParse(r.data);
  if (!d.success) throw new ValidationError('This back-dated payment request could not be read.');
  const [used] = await tx.select({ id: payments.id }).from(payments).where(eq(payments.backdateRequestId, r.id));
  if (used) throw new ConflictError(PAYMENT_MESSAGES.backdateNotApproved);
  if (d.data.businessDate !== v.businessDate || d.data.amountPaise !== v.amountPaise || d.data.mode !== v.mode || d.data.reference !== reference) {
    throw new ValidationError(PAYMENT_MESSAGES.backdateMismatch);
  }
  return { request: r, data: d.data };
}

/**
 * Posts a payment inside the caller's transaction (B renewal, C part release / closing, E EMI payments call it):
 * PostPaymentInput, validated; refuses cash ≥ cash.limits.receiptBlockAtPaise, a reference already used, a split that
 * moved since the quote, an excess without the customer's choice (MMGC 1.2: credit or refund, asked every time); writes the payment, PAYMENT event, postings, credit entry,
 * customer event PAYMENT_RECEIVED, receipt outbox row; audit last.
 *
 * Track A details: lock order (AM-6) back-date request → loan → customer credit (only with an excess) → receipt counter
 * → audit last. Interest and penal are recognised first as the difference (servicing-state recogniseInterestInTx, source
 * the payment). An excess is held as credit (PAYMENT_EXCESS) whatever the customer chose (AM-7 I5); a REFUND choice
 * raises the `payments.creditHeld` item for Accounts / OH, who raise the CREDIT_REFUND (AM-13 — who raises it is open,
 * S-10), so `refundRequestId` is null. Optional input fields: `receivingAccountId` (UPI / BANK with more than one MMGC
 * bank account) and `settlement` (a closing payment, AM-17).
 */
export async function postPaymentInTx(tx: Tx, actor: Actor, input: unknown): Promise<PostedPayment> {
  assertCan(actor, 'payments.post');
  const v = parseInput(postPaymentSchema, input);
  const today = todayIST();
  const businessDate = v.businessDate ?? today;
  if (businessDate > today) throw new ValidationError(PAYMENT_MESSAGES.future);
  const reference = referenceOf(v.mode, v.reference);
  // AM-6: the back-date request before the loan.
  let backdate: Awaited<ReturnType<typeof lockBackdateRequest>> | null = null;
  if (businessDate < today) {
    if (!v.backdateRequestId) throw new ValidationError(PAYMENT_MESSAGES.backdateNeeded);
    backdate = await lockBackdateRequest(tx, { ...v, businessDate }, reference);
  } else if (v.backdateRequestId) {
    throw new ValidationError('A payment dated today needs no back-dated request.');
  }
  const l = await servicingLoan(tx, v.loanId, { lock: true });
  assertLoanInScope(actor, l);
  await assertReadyForMoney(tx, l);
  if (backdate) await assertNothingRecordedAfter(tx, l, businessDate);
  await assertNoTopUpPayoutInFlight(tx, l.id); // M2 C-7

  const amountPaise = BigInt(v.amountPaise);
  if (v.mode === 'CASH') {
    const limit = await cashBlockAt(tx);
    if (amountPaise >= limit) {
      const m = `Cash receipts must be below ${formatINR(limit)}. Take ${formatINR(amountPaise)} by UPI or bank transfer.`;
      throw new ValidationError(m, { mode: m });
    }
  }
  if (reference) {
    const [used] = await tx.select({ id: payments.id }).from(payments)
      .where(and(sql`upper(${payments.reference}) = ${reference}`, isNull(payments.reversedByRequestId), sql`${payments.mode} <> 'CASH'`)).limit(1);
    if (used) throw new ValidationError(PAYMENT_MESSAGES.referenceUsed, { reference: PAYMENT_MESSAGES.referenceUsed });
  }
  // Final review m-A3: a back-dated payment carries the proof its request was raised with (checked then, against its
  // raiser); a different one sent now is refused.
  let proofDocumentId = v.proofDocumentId ?? null;
  if (backdate) {
    if (proofDocumentId !== null && proofDocumentId !== backdate.data.proofDocumentId) throw new ValidationError(PAYMENT_MESSAGES.backdateMismatch);
    proofDocumentId = backdate.data.proofDocumentId;
    if (proofDocumentId) await assertPaymentProof(tx, actor, l, proofDocumentId, { uploadedBy: backdate.request.raisedBy });
  } else if (proofDocumentId) {
    await assertPaymentProof(tx, actor, l, proofDocumentId);
  }

  const excessChoice = backdate ? backdate.data.excessChoice : v.excessChoice ?? null;
  const paymentId = randomUUID();
  // Stage 6 · F: the approved waiver first (recognition, WAIVER posting and event), so the payment is planned on the rest.
  const waived = v.waiverRequestId
    ? await applyWaiverInTx(tx, actor, l, { requestId: v.waiverRequestId, paymentId, businessDate, amountPaise })
    : null;
  const creditBefore = await creditBalance(tx, l.customerId, l.concernId);
  const plan = await counterPlan(tx, l, businessDate, amountPaise, excessChoice, v.settlement ?? false, creditBefore);
  if (plan.choiceNeeded) throw new ValidationError(PAYMENT_MESSAGES.excessChoice, { excessChoice: PAYMENT_MESSAGES.excessChoice });
  if (plan.paysOff && !v.settlement) throw new ConflictError(PAYMENT_MESSAGES.fullPayoff);
  const b = plan.buckets;
  const expected = v.expectedSplit;
  const same = BigInt(expected.interestPaise) === b.interestPaise && BigInt(expected.penalPaise) === b.penalPaise
    && BigInt(expected.principalPaise) === b.principalPaise && BigInt(expected.feesPaise) === b.feesPaise && BigInt(expected.excessPaise) === b.excessPaise;
  if (!same) throw new ConflictError(backdate ? PAYMENT_MESSAGES.backdateMoved : PAYMENT_MESSAGES.splitMoved);
  if (backdate) {
    const q = backdate.data.quotedSplit;
    if (BigInt(q.interestPaise) !== b.interestPaise || BigInt(q.penalPaise) !== b.penalPaise || BigInt(q.principalPaise) !== b.principalPaise
      || BigInt(q.feesPaise) !== b.feesPaise) throw new ConflictError(PAYMENT_MESSAGES.backdateMoved);
  }

  const receivingCode = await receivingAccount(tx, l, v.mode, v.receivingAccountId);
  // AM-6: customer credit (advisory) before the counter.
  if (b.excessPaise > 0n) await lockCustomerCredit(tx, l.customerId, l.concernId);
  const receiptNo = await nextReceiptNo(tx, l.concernCode);

  // 1. Interest recognised first, as the difference (3a M-7), as of the payment's date — before the payment's own posting.
  const recognised = await recogniseInterestInTx(tx, actor, l, {
    interestPaise: plan.dues.due.find((x) => x.bucket === 'INTEREST')?.paise ?? 0n,
    penalPaise: plan.dues.due.find((x) => x.bucket === 'PENAL')?.paise ?? 0n,
    feesPaise: plan.dues.due.find((x) => x.bucket === 'FEES')?.paise ?? 0n,
  }, businessDate, { type: 'payment', id: paymentId });
  // 2. The PAYMENT posting (an excess is held as customer credit — CR customer payable — whatever the choice, AM-7 I5).
  await ensureServicingAccounts(tx, { concernId: l.concernId, concernCode: l.concernCode, loanType: l.type });
  if (b.excessPaise > 0n) await ensureCustomerPayableAccount(tx, { concernId: l.concernId, concernCode: l.concernCode });
  const posted = await post(tx, actor, postPayment({
    ...postingContext(l, businessDate), paymentId, receiptNo, mode: v.mode, receivingAccountCode: receivingCode,
    interestPaise: b.interestPaise, penalPaise: b.penalPaise, principalPaise: b.principalPaise, feesPaise: b.feesPaise, creditPaise: b.excessPaise,
  }));
  // 3. The PAYMENT event (the engine's one mapping), then the receipt row that repeats it.
  const ev = plan.payload(paymentId, v.mode);
  const [event] = await tx.insert(loanEvents).values({
    loanId: l.id, seq: await nextEventSeq(tx, l.id), kind: 'PAYMENT', eventDate: businessDate, principalPaise: ev.principalPaise,
    interestPaise: ev.interestPaise, payload: ev.payload as Record<string, unknown>, createdBy: actor.staffId,
  }).returning({ id: loanEvents.id });
  if (backdate) await assertReadableToday(tx, l, today, businessDate);
  try {
    await tx.insert(payments).values({
      id: paymentId, receiptNo, concernId: l.concernId, loanId: l.id, customerId: l.customerId, branchId: l.branchId, businessDate, mode: v.mode,
      reference, proofDocumentId, amountPaise, interestPaise: b.interestPaise, penalPaise: b.penalPaise,
      principalPaise: b.principalPaise, feesPaise: b.feesPaise, excessPaise: b.excessPaise, excessHandling: b.excessPaise > 0n ? excessChoice : null,
      receivedBy: actor.staffId, backdateRequestId: backdate?.request.id ?? null, loanEventId: event!.id, ledgerTransactionId: posted.transactionId,
      // M2 I-1: the interest / penal recognition (the DB checks its kind) — a late charge alone is a FEE_CHARGE, named by none.
      recognitionTransactionId: waived?.recognitionTransactionId ?? recognised.interestTransactionId,
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ValidationError(PAYMENT_MESSAGES.referenceUsed, { reference: PAYMENT_MESSAGES.referenceUsed });
    throw e;
  }
  // 4. The excess held as the customer's credit (MMGC 1.2; AM-13: a refund choice is raised from the credit list).
  if (b.excessPaise > 0n) {
    await tx.insert(customerCreditEntries).values({
      customerId: l.customerId, concernId: l.concernId, deltaPaise: b.excessPaise, source: 'PAYMENT_EXCESS', sourceId: paymentId, loanId: l.id,
      ledgerTransactionId: posted.transactionId, note: excessChoice === 'REFUND' ? 'The customer asked for a refund' : 'Kept as credit', createdBy: actor.staffId,
    });
    await tx.insert(customerEvents).values({
      customerId: l.customerId, kind: 'CREDIT_HELD', actorStaffId: actor.staffId, entityType: 'payment', entityId: paymentId,
      summary: toAuditJson({ receiptNo, subHead: l.subHead, amountPaise: b.excessPaise, choice: excessChoice }) as Record<string, unknown>,
    });
    await createActionItem(tx, {
      kind: 'payments.creditHeld', assigneeRole: excessChoice === 'REFUND' ? 'ACCOUNTS' : 'OH', branchId: l.branchId, entityType: 'customer',
      entityId: l.customerId, href: `/customers/${l.customerCid}?tab=money`,
      params: { customer: l.customerName, amount: formatINR(b.excessPaise), concern: l.concernCode },
      dedupeKey: `payments.creditHeld:${paymentId}`,
    });
  }
  // H: the approved back-dated payment is posted — its My-actions item closes.
  if (backdate) await completeActionItemsByDedupeKey(tx, `payments.backdateApproved:${backdate.request.id}`, actor.staffId);
  await tx.insert(customerEvents).values({
    customerId: l.customerId, kind: 'PAYMENT_RECEIVED', actorStaffId: actor.staffId, entityType: 'payment', entityId: paymentId,
    summary: toAuditJson({ receiptNo, subHead: l.subHead, amountPaise, mode: v.mode, businessDate }) as Record<string, unknown>,
  });
  // 5. The receipt PDF through the outbox (worker documents-generate) — never inside the money transaction.
  const [job] = await tx.insert(documentJobs).values({
    kind: 'PAYMENT_RECEIPT', sourceType: 'payment', sourceId: paymentId, loanId: l.id, customerId: l.customerId,
  }).returning({ id: documentJobs.id });
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'payment.posted', entityType: 'payment', entityId: paymentId,
    after: {
      receiptNo, loanId: l.id, subHead: l.subHead, businessDate, mode: v.mode, amountPaise, split: b, excessChoice, settlement: v.settlement ?? false,
      backdateRequestId: backdate?.request.id ?? null, ledgerTransactionId: posted.transactionId, recognitionTransactionIds: recognised.transactionIds,
      recognisedInterestPaise: recognised.interestPaise, recognisedPenalPaise: recognised.penalPaise,
      waiver: waived ? { requestId: v.waiverRequestId, interestPaise: waived.interestPaise, penalPaise: waived.penalPaise, ledgerTransactionId: waived.ledgerTransactionId } : null,
    },
    ip: actor.ip,
  });
  // M2 C-5: the last instalment paid at the counter (every EMI fell due, nothing left owed) closes an EMI loan here.
  const closureEventId = l.type !== 'GOLD' && !v.settlement ? await closeEmiLoanIfRepaid(tx, actor, l.id, { paymentIds: [paymentId] }, businessDate) : null;
  return {
    paymentId, receiptNo, loanEventId: event!.id, ledgerTransactionId: posted.transactionId, recognitionTransactionIds: recognised.transactionIds,
    creditPaise: b.excessPaise, refundRequestId: null, documentJobId: job!.id, closureEventId,
  };
}

/** The next receipt number of the concern (counter receipt.<CONCERN>, row-locked by the UPDATE). */
async function nextReceiptNo(tx: DbOrTx, concernCode: string): Promise<string> {
  const name = receiptCounterKey(concernCode);
  await tx.insert(counters).values({ name, nextValue: 1 }).onConflictDoNothing();
  const [r] = await tx.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, name))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  return formatReceiptNo(concernCode, Number(r!.issued));
}

/** payments.post: the counter action — one transaction around postPaymentInTx (PostPaymentInput). */
export async function takePayment(db: DbOrTx, actor: Actor, input: unknown): Promise<PostedPayment> {
  return db.transaction((tx) => postPaymentInTx(tx, actor, input));
}

// ---------------------------------------------------------------- payment proof

export const PAYMENT_PROOF_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
export const PAYMENT_PROOF_MAX = 10 * 1024 * 1024;

/**
 * payments.post: stores a UPI / bank payment proof (screenshot or PDF ≤ 10 MB) as the customer's PAYMENT_PROOF under
 * paymentProofPrefix(customer, loan) — only its uploader may attach it to a payment (Stage 2 upload rules: type sniffed
 * from the bytes, photo metadata removed; the object first, the row after, the object removed again on a failure).
 */
export async function uploadPaymentProof(
  db: DbOrTx, s3: S3, actor: Actor, input: { loanId: string; file: { bytes: Uint8Array; mime: string; name?: string | null } },
): Promise<{ documentId: string }> {
  assertCan(actor, 'payments.post');
  if (!uuid.safeParse(input.loanId).success) throw new NotFoundError(SERVICING_MESSAGES.notFound);
  const notAllowed = 'Upload a JPEG, PNG, WebP image or a PDF of at most 10 MB.';
  if (!PAYMENT_PROOF_TYPES[input.file.mime] || input.file.bytes.byteLength === 0 || input.file.bytes.byteLength > PAYMENT_PROOF_MAX) {
    throw new ValidationError(notAllowed, { proof: notAllowed });
  }
  const mime = sniffDocumentMime(input.file.bytes);
  if (!mime || !PAYMENT_PROOF_TYPES[mime]) throw new ValidationError(notAllowed, { proof: notAllowed });
  const l = await servicingLoan(db, input.loanId);
  assertLoanInScope(actor, l);
  const documentId = randomUUID();
  const s3Key = `${paymentProofPrefix(l.customerId, l.id)}${documentId}.${PAYMENT_PROOF_TYPES[mime]}`;
  const bytes = mime === 'application/pdf' ? input.file.bytes : stripPhotoMetadata(input.file.bytes, mime);
  await putObject(s3, filesBucket(), s3Key, bytes, mime);
  try {
    await db.transaction(async (tx) => {
      await tx.insert(documents).values({
        // Final review P-M26: the proof is filed on its loan (the loan's documents list shows it), as the consent photo is.
        id: documentId, customerId: l.customerId, loanId: l.id, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key, sha256: createHash('sha256').update(bytes).digest('hex'),
        mime, sizeBytes: bytes.byteLength, originalName: null, uploadedBy: actor.staffId,
      });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'payment.proof_uploaded', entityType: 'document', entityId: documentId,
        after: { loanId: l.id, subHead: l.subHead, mime, sizeBytes: bytes.byteLength }, ip: actor.ip,
      });
    });
  } catch (e) {
    await deleteObjects(s3, filesBucket(), [s3Key]).catch(() => console.error('[payments] orphan proof object could not be removed', { documentId }));
    throw e;
  }
  return { documentId };
}

// ---------------------------------------------------------------- back-dated payments

const backdateInputSchema = z.object({
  loanId: uuid,
  businessDate: isoDate,
  amountPaise: positivePaiseString,
  mode: z.enum(PAYMENT_MODES, 'Choose how the customer paid'),
  reference: z.string().trim().max(60).nullable().optional(),
  proofDocumentId: uuid.nullable().optional(),
  excessChoice: z.enum(EXCESS_CHOICES).nullable().optional(),
  reason: z.string().trim().min(3, 'Say why the payment is dated earlier (at least 3 characters)').max(500),
}).strict();

/** payments.backdate.request: raises PAYMENT_BACKDATE (paymentBackdateRequestDataSchema; ≤ payments.backdate.maxDaysBack). */
export async function requestBackdatedPayment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'payments.backdate.request');
  const v = parseInput(backdateInputSchema, input);
  return db.transaction(async (tx) => {
    const { maxDaysBack } = await getRequiredSetting(tx, 'payments.backdate');
    const today = todayIST();
    if (v.businessDate >= today) throw new ValidationError('A back-dated payment is dated before today. For today, take the payment normally.', { businessDate: 'Pick a date before today' });
    if (v.businessDate < addDays(today, -maxDaysBack)) {
      const m = `A payment can be dated at most ${maxDaysBack} day(s) back.`;
      throw new ValidationError(m, { businessDate: m });
    }
    const l = await servicingLoan(tx, v.loanId);
    if (!can(actor, 'payments.backdate.request', { branchId: l.branchId })) throw new NotFoundError(SERVICING_MESSAGES.notFound);
    await assertReadyForMoney(tx, l);
    await assertNothingRecordedAfter(tx, l, v.businessDate);
    const reference = referenceOf(v.mode, v.reference);
    if (v.proofDocumentId) {
      if (v.mode === 'CASH') throw new ValidationError(PAYMENT_MESSAGES.proof, { proofDocumentId: PAYMENT_MESSAGES.proof });
      await assertPaymentProof(tx, actor, l, v.proofDocumentId);
    }
    if (v.mode === 'CASH' && BigInt(v.amountPaise) >= await cashBlockAt(tx)) {
      throw new ValidationError(`Cash receipts must be below ${formatINR(await cashBlockAt(tx))}.`, { mode: 'Take it by UPI or bank transfer' });
    }
    const creditPaise = await creditBalance(tx, l.customerId, l.concernId);
    const p = await counterPlan(tx, l, v.businessDate, BigInt(v.amountPaise), v.excessChoice ?? null, false, creditPaise);
    if (p.choiceNeeded) throw new ValidationError(PAYMENT_MESSAGES.excessChoice, { excessChoice: PAYMENT_MESSAGES.excessChoice });
    if (p.paysOff) throw new ConflictError(PAYMENT_MESSAGES.fullPayoff);
    const b = p.buckets;
    const data = paymentBackdateRequestDataSchema.parse({
      loanId: l.id, businessDate: v.businessDate, amountPaise: v.amountPaise, mode: v.mode, reference, proofDocumentId: v.proofDocumentId ?? null,
      quotedSplit: { interestPaise: b.interestPaise.toString(), penalPaise: b.penalPaise.toString(), principalPaise: b.principalPaise.toString(), feesPaise: b.feesPaise.toString() },
      excessPaise: b.excessPaise.toString(), excessChoice: b.excessPaise > 0n ? v.excessChoice ?? null : null, reason: v.reason,
    });
    const r = await raiseRequest(tx, actor, { type: 'PAYMENT_BACKDATE', customerId: l.customerId, amountPaise: v.amountPaise, loanId: l.id, data });
    return { requestId: r.requestId, ref: r.ref };
  });
}

/** Approved back-dated payments of a loan that are not posted yet (the payment panel offers to post them). */
export async function approvedBackdates(db: DbOrTx, actor: Actor, loanId: string) {
  assertCan(actor, 'payments.post');
  const rows = await db.select({ id: requests.id, ref: requests.ref, data: requests.data }).from(requests)
    .leftJoin(payments, eq(payments.backdateRequestId, requests.id))
    .where(and(eq(requests.type, 'PAYMENT_BACKDATE'), eq(requests.loanId, loanId), eq(requests.status, 'COMPLETED'), isNull(requests.withdrawnAt), isNull(payments.id)))
    .orderBy(desc(requests.raisedAt));
  return rows.flatMap((r) => {
    const d = paymentBackdateRequestDataSchema.safeParse(r.data);
    return d.success ? [{ requestId: r.id, ref: r.ref, data: d.data }] : [];
  });
}

// ---------------------------------------------------------------- reversal

const reversalInputSchema = z.object({
  paymentId: uuid,
  reason: z.string().trim().min(3, 'Say why the payment is reversed (at least 3 characters)').max(500),
}).strict();

/** payments.reverse.request: raises PAYMENT_REVERSAL for `{ paymentId, reason }` (an MD approves). */
export async function requestPaymentReversal(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'payments.reverse.request');
  const v = parseInput(reversalInputSchema, input);
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(payments).where(eq(payments.id, v.paymentId));
    if (!p || !can(actor, 'payments.reverse.request', { branchId: p.branchId })) throw new NotFoundError('This payment was not found.');
    if (p.reversedByRequestId) throw new ConflictError('This payment has already been reversed.');
    const [loan] = await tx.select({ status: loans.status }).from(loans).where(eq(loans.id, p.loanId));
    if (loan?.status === 'CLOSED') throw new ConflictError(PAYMENT_MESSAGES.reverseClosed);
    await assertNothingAfterPayment(tx, p.loanId, p.loanEventId);
    const data = paymentReversalRequestDataSchema.parse({ paymentId: p.id, loanId: p.loanId, reason: v.reason });
    try {
      const r = await tx.transaction((sp) => raiseRequest(sp, actor, { type: 'PAYMENT_REVERSAL', customerId: p.customerId, amountPaise: null, loanId: p.loanId, data }));
      return { requestId: r.requestId, ref: r.ref };
    } catch (e) {
      if (e instanceof ConflictError || isUniqueViolation(e)) throw new ConflictError('A reversal of this payment (or another request on this loan) is already waiting for a decision.');
      throw e;
    }
  });
}

const requestIdSchema = z.object({ requestId: uuid }).strict();

/**
 * Final review I-17 / C-4: a payment is reversed only while nothing in force follows it on the loan — the splits of
 * later payments were made with it (answer 1.1), and a part release after it was allowed because of it.
 */
async function assertNothingAfterPayment(db: DbOrTx, loanId: string, loanEventId: string): Promise<void> {
  const events = await loanEventsOf(db, loanId);
  const target = events.find((e) => e.id === loanEventId);
  if (!target) return;
  const after = liveEvents(events).filter((e) => e.seq > target.seq);
  if (after.some((e) => e.kind === 'PART_RELEASE')) throw new ConflictError(PAYMENT_MESSAGES.reverseReleased);
  if (after.length > 0) throw new ConflictError(PAYMENT_MESSAGES.reverseLater);
}

/**
 * The approved (COMPLETED) PAYMENT_REVERSAL `{ requestId }`: REVERSAL event + ledger reverse of the payment's postings +
 * credit entries reversed + payments.reversed_by set once, in one transaction. The ledger screen refuses reversing a
 * PAYMENT posting directly.
 *
 * Run by the raiser or any holder of payments.reverse.request (AM-9). Lock order: request → payment row → loan →
 * customer credit → audit. The loan is re-derived without the payment before committing: a later payment that
 * depended on it (e.g. more interest settled than charged) is refused — reverse the later payment first (AM-17).
 */
export async function reversePayment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ reversalEventId: string; ledgerTransactionIds: string[] }> {
  const v = parseInput(requestIdSchema, input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requests).where(eq(requests.id, v.requestId)).for('update');
    if (!r || r.type !== 'PAYMENT_REVERSAL') throw new NotFoundError('This reversal request was not found.');
    if (r.raisedBy !== actor.staffId && !can(actor, 'payments.reverse.request', { branchId: r.branchId })) throw new ForbiddenError();
    if (r.status !== 'COMPLETED') throw new ConflictError('This reversal is not approved yet.');
    if (r.withdrawnAt) throw new ConflictError(WITHDRAWN_APPROVAL_MESSAGE);
    await closeToCompleteItem(tx, r.id, actor.staffId); // P-I2: the raiser's "carry it out" item
    const d = paymentReversalRequestDataSchema.parse(r.data);
    const [p] = await tx.select().from(payments).where(eq(payments.id, d.paymentId)).for('update');
    if (!p || p.loanId !== d.loanId) throw new NotFoundError('This payment was not found.');
    if (p.reversedByRequestId) throw new ConflictError('This payment has already been reversed.');
    const l = await servicingLoan(tx, p.loanId, { lock: true });
    if (l.status === 'CLOSED') throw new ConflictError(PAYMENT_MESSAGES.reverseClosed);
    await assertNothingAfterPayment(tx, l.id, p.loanEventId);
    const today = todayIST();
    // REVERSAL event first (the receipt mark needs it), then the mark.
    const [ev] = await tx.insert(loanEvents).values({
      loanId: l.id, seq: await nextEventSeq(tx, l.id), kind: 'REVERSAL', eventDate: today, createdBy: actor.staffId,
      payload: { reversesEventId: p.loanEventId, requestId: r.id, reason: d.reason },
    }).returning({ id: loanEvents.id });
    // Stage 6 · F (DV 6.202): the waiver used with this payment is reversed with it.
    const waiver = await waiverOfPayment(tx, p.id);
    if (waiver) {
      await tx.insert(loanEvents).values({
        loanId: l.id, seq: await nextEventSeq(tx, l.id), kind: 'REVERSAL', eventDate: today, createdBy: actor.staffId,
        payload: { reversesEventId: waiver.loanEventId, requestId: r.id, reason: d.reason },
      });
    }
    // Re-derive the loan without the payment before anything else is written (AM-17).
    if (l.type === 'GOLD') {
      const s = await goldEngineState(tx, l);
      try {
        goldDues(s, today, 'ORDINARY');
      } catch (e) {
        if (e instanceof ValidationError && e.message === SERVICING_MESSAGES.eventsUnreadable) {
          throw new ConflictError('The loan cannot do without this payment: a later payment or change depends on it. Reverse the later payment first.');
        }
        throw e;
      }
    }
    await tx.update(payments).set({ reversedByRequestId: r.id, reversedAt: new Date() }).where(eq(payments.id, p.id));
    // The payment's postings, mirrored: the PAYMENT posting and the recognition made for it (source 'payment').
    const originals = await tx.select({ id: ledgerTransactions.id, kind: ledgerTransactions.kind }).from(ledgerTransactions)
      .where(and(eq(ledgerTransactions.sourceType, 'payment'), eq(ledgerTransactions.sourceId, p.id)))
      .orderBy(desc(ledgerTransactions.txnNo));
    if (waiver) originals.unshift({ id: waiver.ledgerTransactionId, kind: 'WAIVER' });
    const ids: string[] = [];
    for (const o of originals) ids.push((await reverse(tx, actor, { transactionId: o.id, reason: `Payment ${p.receiptNo} reversed: ${d.reason}`, businessDate: today })).transactionId);
    if (p.excessPaise > 0n) {
      await lockCustomerCredit(tx, p.customerId, p.concernId);
      if (await creditBalance(tx, p.customerId, p.concernId) < p.excessPaise) {
        throw new ConflictError('The credit this payment left has already been used or refunded. Reverse that first, then this payment.');
      }
      await tx.insert(customerCreditEntries).values({
        customerId: p.customerId, concernId: p.concernId, deltaPaise: -p.excessPaise, source: 'REVERSAL', sourceId: r.id, loanId: p.loanId,
        ledgerTransactionId: ids.find((_, i) => originals[i]!.kind === 'PAYMENT') ?? null, note: `Payment ${p.receiptNo} reversed`, createdBy: actor.staffId,
      });
    }
    // Final review m-A5: the credit this payment left is gone — its "use or refund the credit" item closes with it.
    await completeActionItemsByDedupeKey(tx, `payments.creditHeld:${p.id}`, actor.staffId);
    await tx.insert(customerEvents).values({
      customerId: p.customerId, kind: 'PAYMENT_REVERSED', actorStaffId: actor.staffId, entityType: 'payment', entityId: p.id,
      summary: toAuditJson({ receiptNo: p.receiptNo, subHead: l.subHead, amountPaise: p.amountPaise, ref: r.ref }) as Record<string, unknown>,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'payment.reversed', entityType: 'payment', entityId: p.id,
      after: { receiptNo: p.receiptNo, requestId: r.id, ref: r.ref, reversalEventId: ev!.id, ledgerTransactionIds: ids, amountPaise: p.amountPaise },
      reason: d.reason, ip: actor.ip,
    });
    return { reversalEventId: ev!.id, ledgerTransactionIds: ids };
  });
}

// ---------------------------------------------------------------- receipts

const receiptColumns = {
  paymentId: payments.id, receiptNo: payments.receiptNo, loanId: payments.loanId, subHead: loans.subHead, customerCid: customers.cid,
  customerName: customers.fullName, businessDate: payments.businessDate, mode: payments.mode, amountPaise: payments.amountPaise,
  receivedByName: staff.name, reversedBy: payments.reversedByRequestId, branchId: payments.branchId,
};
const toReceiptRow = ({ reversedBy, branchId: _b, ...r }: { reversedBy: string | null; branchId: string } & Omit<ReceiptRow, 'reversed'>): ReceiptRow => ({
  ...r, reversed: reversedBy !== null,
});

/** loans.view: one payment (receipt), branch-scoped. */
export async function getPayment(db: DbOrTx, actor: Actor, paymentId: string): Promise<ReceiptRow | null> {
  assertCan(actor, 'loans.view');
  if (!uuid.safeParse(paymentId).success) return null;
  const [r] = await db.select(receiptColumns).from(payments)
    .innerJoin(loans, eq(loans.id, payments.loanId)).innerJoin(customers, eq(customers.id, payments.customerId))
    .innerJoin(staff, eq(staff.id, payments.receivedBy)).where(eq(payments.id, paymentId));
  if (!r || !can(actor, 'loans.view', { branchId: r.branchId })) return null;
  return toReceiptRow(r);
}

/** payments.post: today's receipts (my branch; all-branch roles see every branch). */
export async function listReceipts(db: DbOrTx, actor: Actor, query: { businessDate?: string }): Promise<ReceiptRow[]> {
  assertCan(actor, 'payments.post');
  const date = query.businessDate && isIsoDate(query.businessDate) ? query.businessDate : todayIST();
  const scope = branchScope(actor, 'payments.post');
  const rows = await db.select(receiptColumns).from(payments)
    .innerJoin(loans, eq(loans.id, payments.loanId)).innerJoin(customers, eq(customers.id, payments.customerId))
    .innerJoin(staff, eq(staff.id, payments.receivedBy))
    .where(and(eq(payments.businessDate, date), scope ? eq(payments.branchId, scope) : undefined))
    .orderBy(desc(payments.receivedAt))
    .limit(500);
  return rows.map(toReceiptRow);
}

/** Everything the receipt page and the receipt PDF show about one payment (branch-scoped; null when out of scope). */
export async function paymentDetail(db: DbOrTx, actor: Actor, paymentId: string) {
  const row = await getPayment(db, actor, paymentId);
  if (!row) return null;
  const [p] = await db.select().from(payments).where(eq(payments.id, paymentId));
  const [doc] = await db.select({ jobId: documentJobs.id, documentId: documentJobs.documentId, doneAt: documentJobs.doneAt }).from(documentJobs)
    .where(and(eq(documentJobs.kind, 'PAYMENT_RECEIPT'), eq(documentJobs.sourceType, 'payment'), eq(documentJobs.sourceId, paymentId)));
  const [rev] = p!.reversedByRequestId ? [] : await db.select({ id: requests.id, ref: requests.ref, status: requests.status, raisedBy: requests.raisedBy }).from(requests)
    .where(and(eq(requests.type, 'PAYMENT_REVERSAL'), sql`${requests.data}->>'paymentId' = ${paymentId}`, inArray(requests.status, ['PENDING', 'RETURNED', 'COMPLETED']), isNull(requests.withdrawnAt)))
    .orderBy(desc(requests.raisedAt)).limit(1);
  return {
    ...row, reference: p!.reference, interestPaise: p!.interestPaise, penalPaise: p!.penalPaise, principalPaise: p!.principalPaise, feesPaise: p!.feesPaise,
    excessPaise: p!.excessPaise, excessHandling: p!.excessHandling, customerId: p!.customerId, concernId: p!.concernId,
    reversedAt: p!.reversedAt, receiptDocumentId: doc?.documentId ?? null, receiptJobId: doc?.jobId ?? null, reversalRequest: rev ?? null,
    // Final review P-M18: the loan's type, so the customer's message names a gold loan only when it is one.
    loanType: (await db.select({ type: loans.type }).from(loans).where(eq(loans.id, p!.loanId)))[0]?.type ?? null,
  };
}

// ---------------------------------------------------------------- month-end recognition

/** The last day of `date`'s month. */
const monthEnd = (date: string): string => {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/**
 * Worker job interest-month-end: recognises interest at month end when ledger.interestRecognition says so (no-op otherwise).
 *
 * Runs its body only on the last day of the month (IST) and only under ON_SETTLEMENT_AND_MONTH_END (unset: nothing —
 * the CA's question A-11). Each open gold loan with a readable scheme: one short transaction (loan locked), the
 * difference up to the month end, source interest_month_end '<loan>:<YYYY-MM>' (one per loan and month — a re-run
 * skips it). A loan that cannot be read is skipped and counted, never posted as ₹0.
 */
export async function runInterestMonthEnd(db: DbOrTx, now: Date = new Date()): Promise<{ loans: number; posted: number }> {
  const today = todayIST(now);
  if (monthEnd(today) !== today) return { loans: 0, posted: 0 };
  const rule = await getSettingStrict(db, 'ledger.interestRecognition');
  if (rule !== 'ON_SETTLEMENT_AND_MONTH_END') return { loans: 0, posted: 0 };
  const month = today.slice(0, 7);
  const open = await db.select({ id: loans.id }).from(loans)
    .where(and(eq(loans.status, 'OPEN'), sql`${loans.schemeId} IS NOT NULL`)).orderBy(loans.id);
  let posted = 0;
  for (const { id } of open) {
    try {
      const n = await db.transaction(async (tx) => {
        const l = await servicingLoan(tx, id, { lock: true });
        if (l.status !== 'OPEN' || (l.source === 'IMPORT' && (l.openingAnchor === null || !(await openingBalancePosted(tx, l.id))))) return 0;
        const source = interestMonthEndSource(l.id, month);
        const [done] = await tx.select({ id: ledgerTransactions.id }).from(ledgerTransactions)
          .where(and(eq(ledgerTransactions.sourceType, source.type), eq(ledgerTransactions.sourceId, source.id))).limit(1);
        if (done) return 0;
        let due: { interestPaise: bigint; penalPaise: bigint; feesPaise?: bigint };
        if (l.type === 'GOLD') {
          const d = goldDues(await goldEngineState(tx, l), today, 'ORDINARY');
          due = { interestPaise: d.interestDuePaise, penalPaise: d.penalDuePaise };
        } else {
          // H: EMI loans — the interest of the instalments due and the charges due, recognised as the difference (E For H 2).
          const d = await duesProviderFor(l.type)(tx, l.id, today);
          const of = (b: string) => d.due.find((x) => x.bucket === b)?.paise ?? 0n;
          due = { interestPaise: of('INTEREST'), penalPaise: 0n, feesPaise: of('FEES') };
        }
        const r = await recogniseInterestInTx(tx, null, l, due, today, source);
        return r.transactionIds.length;
      });
      posted += n;
    } catch (e) {
      // A loan that cannot be read (scheme, events) is left for its servicing screen to flag; name only (no personal data).
      console.error('[interest-month-end] loan skipped', { name: e instanceof Error ? e.name : typeof e });
    }
  }
  return { loans: open.length, posted };
}
