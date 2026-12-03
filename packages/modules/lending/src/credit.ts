// Owner: 3b track A. Customer credit (answer 1.2): balance per concern, adjustment to a loan (approved CREDIT_ADJUSTMENT), refund (CREDIT_REFUND → two-person payout). Lock: pg_advisory_xact_lock per (customer, concern) after the loans.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { z } from 'zod';
import {
  and, asc, concerns, customerCreditEntries, customerEvents, customers, desc, eq, isNull, ledgerAccounts, loanEvents, loans, requests, sql, staff, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  PAYOUT_MODES, adjustmentInPayloadSchema, creditAdjustmentRequestDataSchema, creditRefundRequestDataSchema, formatINR, paymentPlan, positivePaiseString,
  todayIST,
} from '@mmgc/domain';
import { ensureCustomerPayableAccount, ensureServicingAccounts, post, postCreditAdjustment, postRefund } from '@mmgc/ledger';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, can, parseInput, recordAudit, toAuditJson, type Actor,
} from '@mmgc/platform';
import { WITHDRAWN_APPROVAL_MESSAGE, closeToCompleteItem, raiseRequest, requestCustomerId } from '@mmgc/workflow';
import { planPayment } from './dues-provider';
import { closeEmiLoanIfRepaid, emiLoanDues } from './emi-loans';
import { creditBalance, lockCustomerCredit } from './payments';
import {
  SERVICING_MESSAGES, assertNoTopUpPayoutInFlight, assertServiceable, engine, goldDues, goldEngineState, nextEventSeq, openingBalancePosted, postingContext, recogniseInterestInTx,
  servicingLoan,
} from './servicing-state';
import type { CustomerCreditBalance, PayoutCompletion, PayoutCompletionInput, PayoutTerms, RequestRecord } from './types-3b';

const uuid = z.uuid();
const reason = z.string().trim().min(3, 'Give a reason (at least 3 characters)').max(500);

export const CREDIT_MESSAGES = {
  notEnough: (have: bigint) => `The customer’s credit in this concern is ${formatINR(have)}, less than the amount asked.`,
  moreThanOwed: 'The amount is more than the loan owes today. Use at most what it owes.',
  /** M2 I-11: an EMI loan takes credit only for what has fallen due (charges, interest and principal of EMIs due). */
  moreThanOwedEmi: 'The amount is more than what has fallen due on this EMI loan today. Apply the credit on or after the EMI date, for at most what is due.',
  paysOff: 'This adjustment would pay the whole loan off. Close the loan instead; the closing uses the approved credit.',
} as const;

async function customerInScope(db: DbOrTx, actor: Actor, customerId: string, p: 'customers.view' | 'credit.refund.request') {
  const [c] = await db.select({ id: customers.id, branchId: customers.branchId, name: customers.fullName, cid: customers.cid }).from(customers)
    .where(eq(customers.id, customerId));
  if (!c || !can(actor, p, { branchId: c.branchId })) throw new NotFoundError('This customer was not found.');
  return c;
}

/** customers.view: the customer's credit per concern (Customer 360 credit slot). */
export async function customerCredit(db: DbOrTx, actor: Actor, customerId: string): Promise<CustomerCreditBalance[]> {
  assertCan(actor, 'customers.view');
  if (!uuid.safeParse(customerId).success) throw new NotFoundError('This customer was not found.');
  await customerInScope(db, actor, customerId, 'customers.view');
  const rows = await db.select({
    concernId: customerCreditEntries.concernId, concernCode: concerns.code, s: sql<string>`sum(${customerCreditEntries.deltaPaise})`,
  }).from(customerCreditEntries).innerJoin(concerns, eq(concerns.id, customerCreditEntries.concernId))
    .where(eq(customerCreditEntries.customerId, customerId))
    .groupBy(customerCreditEntries.concernId, concerns.code).orderBy(asc(concerns.code));
  return rows.map((r) => ({ concernId: r.concernId, concernCode: r.concernCode, balancePaise: BigInt(r.s) }));
}

/** customers.view: the customer's credit entries, newest first (the Customer 360 card's history). */
export async function customerCreditHistory(db: DbOrTx, actor: Actor, customerId: string) {
  assertCan(actor, 'customers.view');
  if (!uuid.safeParse(customerId).success) return [];
  await customerInScope(db, actor, customerId, 'customers.view');
  return db.select({
    id: customerCreditEntries.id, concernCode: concerns.code, deltaPaise: customerCreditEntries.deltaPaise, source: customerCreditEntries.source,
    note: customerCreditEntries.note, createdAt: customerCreditEntries.createdAt, byName: staff.name,
  }).from(customerCreditEntries).innerJoin(concerns, eq(concerns.id, customerCreditEntries.concernId))
    .leftJoin(staff, eq(staff.id, customerCreditEntries.createdBy))
    .where(eq(customerCreditEntries.customerId, customerId)).orderBy(desc(customerCreditEntries.createdAt)).limit(50);
}

// ---------------------------------------------------------------- adjustment (credit → a loan)

const adjustmentInputSchema = z.object({ toLoanId: uuid, amountPaise: positivePaiseString, reason }).strict();

/** adjustment.request: raises CREDIT_ADJUSTMENT (creditAdjustmentRequestDataSchema; same concern only — A-7). */
export async function requestAdjustment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'adjustment.request');
  const v = parseInput(adjustmentInputSchema, input);
  return db.transaction(async (tx) => {
    const l = await servicingLoan(tx, v.toLoanId);
    if (!can(actor, 'adjustment.request', { branchId: l.branchId })) throw new NotFoundError(SERVICING_MESSAGES.notFound);
    assertServiceable(l);
    // M2 I-11: EMI loans too (answer 1.2: credit is usable on the next payment through the approved adjustment).
    const have = await creditBalance(tx, l.customerId, l.concernId);
    if (have < BigInt(v.amountPaise)) throw new ValidationError(CREDIT_MESSAGES.notEnough(have), { amountPaise: 'More than the credit' });
    const data = creditAdjustmentRequestDataSchema.parse({ concernId: l.concernId, toLoanId: l.id, amountPaise: v.amountPaise, reason: v.reason });
    const r = await raiseRequest(tx, actor, { type: 'CREDIT_ADJUSTMENT', customerId: l.customerId, amountPaise: v.amountPaise, loanId: l.id, data });
    return { requestId: r.requestId, ref: r.ref };
  });
}

const completeSchema = z.object({
  requestId: uuid,
  /** C's closing: the credit settles part of the closing amount (planned on settlementQuote; the CLOSURE follows in the same transaction). */
  settlement: z.boolean().optional(),
}).strict();

/**
 * The approved CREDIT_ADJUSTMENT `{ requestId }`: ADJUSTMENT_IN event (split per the loan's order), credit entry −, posting.
 *
 * Run by the raiser or any holder of adjustment.request (AM-9) on the COMPLETED request, once. Lock order: request → loan →
 * customer credit → audit. Interest is recognised first (the difference, source the request), then the ADJUSTMENT
 * posting (DR customer payable / CR the buckets), the credit entry (−, source ADJUSTMENT) and the ADJUSTMENT_IN event
 * naming it. Gold loans only (the engine's split has no fee bucket). An ordinary adjustment may not pay the loan off.
 */
export async function completeAdjustment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ loanEventId: string; creditEntryId: string; ledgerTransactionId: string }> {
  const v = parseInput(completeSchema, input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requests).where(eq(requests.id, v.requestId)).for('update');
    if (!r || r.type !== 'CREDIT_ADJUSTMENT') throw new NotFoundError('This adjustment request was not found.');
    if (r.raisedBy !== actor.staffId && !can(actor, 'adjustment.request', { branchId: r.branchId })) throw new ForbiddenError();
    if (r.status !== 'COMPLETED') throw new ConflictError('This adjustment is not approved yet.');
    if (r.withdrawnAt) throw new ConflictError(WITHDRAWN_APPROVAL_MESSAGE);
    await closeToCompleteItem(tx, r.id, actor.staffId); // P-I2: the raiser's "carry it out" item
    const d = creditAdjustmentRequestDataSchema.parse(r.data);
    const [done] = await tx.select({ id: loanEvents.id }).from(loanEvents)
      .where(and(eq(loanEvents.loanId, d.toLoanId), eq(loanEvents.kind, 'ADJUSTMENT_IN'), sql`${loanEvents.payload}->>'requestId' = ${r.id}`));
    if (done) throw new ConflictError('This adjustment has already been applied.');
    const l = await servicingLoan(tx, d.toLoanId, { lock: true });
    assertServiceable(l);
    if (l.concernId !== d.concernId || l.customerId !== r.customerId) throw new ValidationError('The credit and the loan must be the same customer’s, in the same concern.');
    if (l.source === 'IMPORT' && !(await openingBalancePosted(tx, l.id))) throw new ConflictError(SERVICING_MESSAGES.openingNotPosted);
    await assertNoTopUpPayoutInFlight(tx, l.id); // M2 C-7
    if (l.type !== 'GOLD') return completeEmiAdjustment(tx, actor, l, r, d);
    const today = todayIST();
    const amount = BigInt(d.amountPaise);
    const s = await goldEngineState(tx, l);
    const dues = goldDues(s, today, v.settlement ? 'SETTLEMENT' : 'ORDINARY');
    const plan = engine(() => paymentPlan(amount, { interestDuePaise: dues.interestDuePaise, penalDuePaise: dues.penalDuePaise, principalPaise: dues.principalPaise },
      s.order, { excessChoice: null }));
    if (!plan.ok) throw new ValidationError(CREDIT_MESSAGES.moreThanOwed);
    if (!v.settlement && dues.principalPaise > 0n && plan.split.principalPaise === dues.principalPaise) throw new ConflictError(CREDIT_MESSAGES.paysOff);
    // AM-6: customer credit after the loan.
    await lockCustomerCredit(tx, l.customerId, l.concernId);
    const have = await creditBalance(tx, l.customerId, l.concernId);
    if (have < amount) throw new ConflictError(CREDIT_MESSAGES.notEnough(have));
    const recognised = await recogniseInterestInTx(tx, actor, l, { interestPaise: dues.interestDuePaise, penalPaise: dues.penalDuePaise }, today,
      { type: 'request', id: r.id });
    await ensureServicingAccounts(tx, { concernId: l.concernId, concernCode: l.concernCode, loanType: l.type });
    await ensureCustomerPayableAccount(tx, { concernId: l.concernId, concernCode: l.concernCode });
    const posted = await post(tx, actor, postCreditAdjustment({
      ...postingContext(l, today), requestId: r.id, interestPaise: plan.split.interestPaise, penalPaise: plan.split.penalPaise,
      principalPaise: plan.split.principalPaise, feesPaise: 0n,
    }));
    const [entry] = await tx.insert(customerCreditEntries).values({
      customerId: l.customerId, concernId: l.concernId, deltaPaise: -amount, source: 'ADJUSTMENT', sourceId: r.id, loanId: l.id,
      ledgerTransactionId: posted.transactionId, note: `Used on loan ${l.subHead}`, createdBy: actor.staffId,
    }).returning({ id: customerCreditEntries.id });
    const payload = adjustmentInPayloadSchema.parse({
      reason: 'CUSTOMER_CREDIT', requestId: r.id, creditEntryId: entry!.id, correctionInterest: null,
      split: {
        interestPaise: plan.split.interestPaise.toString(), penalPaise: plan.split.penalPaise.toString(), principalPaise: plan.split.principalPaise.toString(),
      },
    });
    const [ev] = await tx.insert(loanEvents).values({
      loanId: l.id, seq: await nextEventSeq(tx, l.id), kind: 'ADJUSTMENT_IN', eventDate: today, principalPaise: plan.split.principalPaise,
      interestPaise: plan.split.interestPaise, payload, createdBy: actor.staffId,
    }).returning({ id: loanEvents.id });
    await tx.insert(customerEvents).values({
      customerId: l.customerId, kind: 'CREDIT_USED', actorStaffId: actor.staffId, entityType: 'loan', entityId: l.id,
      summary: toAuditJson({ ref: r.ref, subHead: l.subHead, amountPaise: amount }) as Record<string, unknown>,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'credit.adjusted', entityType: 'loan', entityId: l.id,
      after: {
        requestId: r.id, ref: r.ref, amountPaise: amount, split: plan.split, loanEventId: ev!.id, creditEntryId: entry!.id, ledgerTransactionId: posted.transactionId,
        recognitionTransactionIds: recognised.transactionIds,
      },
      ip: actor.ip,
    });
    return { loanEventId: ev!.id, creditEntryId: entry!.id, ledgerTransactionId: posted.transactionId };
  });
}

/**
 * M2 I-11: the approved CREDIT_ADJUSTMENT of an EMI loan (inside completeAdjustment's transaction, the loan locked): the
 * credit settles what has FALLEN DUE, split over the scheme's allocation order (E's emiLoanDues + planPayment, as a
 * counter payment); more than is due today is refused (principal not yet due is never taken early). Charges and interest
 * recognised first (the difference), the ADJUSTMENT posting with the fee bucket, the credit entry −, the ADJUSTMENT_IN
 * event (its feesPaise read by the EMI dues). The last instalment settled this way closes the loan (as a payment would).
 * The credit is applied only when a person raises it and it is approved — never automatically (product owner: a person
 * confirms everything).
 */
async function completeEmiAdjustment(
  tx: Tx, actor: Actor, l: Awaited<ReturnType<typeof servicingLoan>>, r: typeof requests.$inferSelect, d: ReturnType<typeof creditAdjustmentRequestDataSchema.parse>,
): Promise<{ loanEventId: string; creditEntryId: string; ledgerTransactionId: string }> {
  const today = todayIST();
  const amount = BigInt(d.amountPaise);
  const dues = await emiLoanDues(tx, l.id, today);
  const split = planPayment(dues, amount);
  if (split.excessPaise > 0n) throw new ValidationError(CREDIT_MESSAGES.moreThanOwedEmi);
  const of = (b: string, xs: { bucket: string; paise: bigint }[]) => xs.find((x) => x.bucket === b)?.paise ?? 0n;
  const buckets = { interestPaise: of('INTEREST', split.lines), principalPaise: of('PRINCIPAL', split.lines), feesPaise: of('FEES', split.lines) };
  await lockCustomerCredit(tx, l.customerId, l.concernId);
  const have = await creditBalance(tx, l.customerId, l.concernId);
  if (have < amount) throw new ConflictError(CREDIT_MESSAGES.notEnough(have));
  const recognised = await recogniseInterestInTx(tx, actor, l, { interestPaise: of('INTEREST', dues.due), penalPaise: 0n, feesPaise: of('FEES', dues.due) }, today,
    { type: 'request', id: r.id });
  await ensureServicingAccounts(tx, { concernId: l.concernId, concernCode: l.concernCode, loanType: l.type });
  await ensureCustomerPayableAccount(tx, { concernId: l.concernId, concernCode: l.concernCode });
  const posted = await post(tx, actor, postCreditAdjustment({ ...postingContext(l, today), requestId: r.id, penalPaise: 0n, ...buckets }));
  const [entry] = await tx.insert(customerCreditEntries).values({
    customerId: l.customerId, concernId: l.concernId, deltaPaise: -amount, source: 'ADJUSTMENT', sourceId: r.id, loanId: l.id,
    ledgerTransactionId: posted.transactionId, note: `Used on loan ${l.subHead}`, createdBy: actor.staffId,
  }).returning({ id: customerCreditEntries.id });
  const payload = adjustmentInPayloadSchema.parse({
    reason: 'CUSTOMER_CREDIT', requestId: r.id, creditEntryId: entry!.id, correctionInterest: null, feesPaise: buckets.feesPaise.toString(),
    split: { interestPaise: buckets.interestPaise.toString(), penalPaise: '0', principalPaise: buckets.principalPaise.toString() },
  });
  const [ev] = await tx.insert(loanEvents).values({
    loanId: l.id, seq: await nextEventSeq(tx, l.id), kind: 'ADJUSTMENT_IN', eventDate: today, principalPaise: buckets.principalPaise,
    interestPaise: buckets.interestPaise, payload, createdBy: actor.staffId,
  }).returning({ id: loanEvents.id });
  await tx.insert(customerEvents).values({
    customerId: l.customerId, kind: 'CREDIT_USED', actorStaffId: actor.staffId, entityType: 'loan', entityId: l.id,
    summary: toAuditJson({ ref: r.ref, subHead: l.subHead, amountPaise: amount }) as Record<string, unknown>,
  });
  const closureEventId = await closeEmiLoanIfRepaid(tx, actor, l.id, { adjustmentEventIds: [ev!.id] }, today);
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'credit.adjusted', entityType: 'loan', entityId: l.id,
    after: {
      requestId: r.id, ref: r.ref, amountPaise: amount, split: buckets, loanEventId: ev!.id, creditEntryId: entry!.id, ledgerTransactionId: posted.transactionId,
      recognitionTransactionIds: recognised.transactionIds, closureEventId,
    },
    ip: actor.ip,
  });
  return { loanEventId: ev!.id, creditEntryId: entry!.id, ledgerTransactionId: posted.transactionId };
}

// ---------------------------------------------------------------- refund (credit → the customer)

const refundInputSchema = z.object({
  customerId: uuid,
  concernId: uuid,
  amountPaise: positivePaiseString,
  /** The payment whose excess the customer asked to have refunded (MMGC 1.2), else null. */
  paymentId: uuid.nullable().optional(),
  mode: z.enum(PAYOUT_MODES, 'Choose how the refund is paid'),
  reason,
}).strict();

/** credit.refund.request: raises CREDIT_REFUND (creditRefundRequestDataSchema). */
export async function requestRefund(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'credit.refund.request');
  const v = parseInput(refundInputSchema, input);
  return db.transaction(async (tx) => {
    const c = await customerInScope(tx, actor, v.customerId, 'credit.refund.request');
    const have = await creditBalance(tx, c.id, v.concernId);
    if (have < BigInt(v.amountPaise)) throw new ValidationError(CREDIT_MESSAGES.notEnough(have), { amountPaise: 'More than the credit' });
    const data = creditRefundRequestDataSchema.parse({
      concernId: v.concernId, amountPaise: v.amountPaise, paymentId: v.paymentId ?? null, mode: v.mode, reason: v.reason,
    });
    const r = await raiseRequest(tx, actor, { type: 'CREDIT_REFUND', customerId: c.id, amountPaise: v.amountPaise, loanId: null, data });
    return { requestId: r.requestId, ref: r.ref };
  });
}

/** preparePayout for a CREDIT_REFUND: the amount (≤ the credit) and concern. */
export async function refundPayoutTerms(tx: Tx, _actor: Actor, request: RequestRecord): Promise<PayoutTerms> {
  const d = creditRefundRequestDataSchema.safeParse(request.data);
  if (!d.success || request.amountPaise == null) throw new ValidationError('This refund request’s details could not be read.');
  const have = await creditBalance(tx, requestCustomerId(request), d.data.concernId);
  if (have < BigInt(d.data.amountPaise)) throw new ConflictError(`${CREDIT_MESSAGES.notEnough(have)} Close this request and raise a new refund.`);
  return { amountPaise: BigInt(d.data.amountPaise), loanId: null, concernId: d.data.concernId };
}

/**
 * checkPayout of a REFUND payout (payout dispatcher): credit entry −, REFUND posting, customer event CREDIT_REFUNDED.
 * Inside checkPayout's transaction, after its checks (two people, cash block); takes the credit lock (AM-6: after the
 * payout and request), refuses when the credit fell below the refund since it was prepared. checkPayout writes the audit.
 */
export async function completeRefund(tx: Tx, actor: Actor, input: PayoutCompletionInput): Promise<PayoutCompletion> {
  const { payout: p, request: r } = input;
  const d = creditRefundRequestDataSchema.safeParse(r.data);
  if (!d.success) throw new ValidationError('This refund request’s details could not be read.');
  const amount = BigInt(d.data.amountPaise);
  if (p.amountPaise !== amount || p.customerId !== r.customerId) throw new ValidationError('The payout does not match the approved refund. Cancel it and prepare it again.');
  await lockCustomerCredit(tx, requestCustomerId(r), d.data.concernId);
  const have = await creditBalance(tx, requestCustomerId(r), d.data.concernId);
  if (have < amount) throw new ConflictError(CREDIT_MESSAGES.notEnough(have));
  const [concern] = await tx.select({ code: concerns.code }).from(concerns).where(eq(concerns.id, d.data.concernId));
  const [src] = await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.id, p.sourceAccountId));
  if (!concern || !src) throw new ValidationError('The refund’s concern or source account was not found.');
  await ensureCustomerPayableAccount(tx, { concernId: d.data.concernId, concernCode: concern.code });
  const posted = await post(tx, actor, postRefund({
    concernId: d.data.concernId, concernCode: concern.code, branchId: r.branchId, businessDate: input.businessDate, payoutId: p.id, amountPaise: amount,
    sourceAccountCode: src.code,
  }));
  const [entry] = await tx.insert(customerCreditEntries).values({
    customerId: requestCustomerId(r), concernId: d.data.concernId, deltaPaise: -amount, source: 'REFUND', sourceId: p.id, loanId: null,
    ledgerTransactionId: posted.transactionId, note: `Refunded (${r.ref})`, createdBy: actor.staffId,
  }).returning({ id: customerCreditEntries.id });
  await tx.insert(customerEvents).values({
    customerId: requestCustomerId(r), kind: 'CREDIT_REFUNDED', actorStaffId: actor.staffId, entityType: 'payout', entityId: p.id,
    summary: toAuditJson({ ref: r.ref, amountPaise: amount, mode: p.mode }) as Record<string, unknown>,
  });
  return { kind: 'REFUND_COMPLETED', loanId: null, ledgerTransactionId: posted.transactionId, creditEntryId: entry!.id };
}


/**
 * customers.view: what the Customer 360 credit card shows — balances per concern, recent entries, the customer's open
 * gold loans (adjustment targets, same concern only), and credit requests still open or approved but not applied.
 */
export async function creditPanel(db: DbOrTx, actor: Actor, customerId: string) {
  const balances = await customerCredit(db, actor, customerId);
  const customer = await customerInScope(db, actor, customerId, 'customers.view');
  const [history, openLoans, reqs] = await Promise.all([
    customerCreditHistory(db, actor, customerId),
    db.select({ id: loans.id, subHead: loans.subHead, concernId: loans.concernId }).from(loans)
      .where(and(eq(loans.customerId, customerId), eq(loans.status, 'OPEN'), eq(loans.type, 'GOLD'))).orderBy(asc(loans.subHead)),
    db.select({ id: requests.id, ref: requests.ref, type: requests.type, status: requests.status, data: requests.data, raisedBy: requests.raisedBy }).from(requests)
      .where(and(eq(requests.customerId, customerId), sql`${requests.type} IN ('CREDIT_ADJUSTMENT', 'CREDIT_REFUND')`, isNull(requests.withdrawnAt),
        sql`${requests.status} IN ('PENDING', 'RETURNED', 'COMPLETED')`)).orderBy(desc(requests.raisedAt)).limit(50),
  ]);
  const usedIds = new Set((await db.select({ sourceId: customerCreditEntries.sourceId }).from(customerCreditEntries)
    .where(and(eq(customerCreditEntries.customerId, customerId), eq(customerCreditEntries.source, 'ADJUSTMENT')))).map((r) => r.sourceId));
  const requestsOpen = reqs.flatMap((r) => {
    if (r.type === 'CREDIT_ADJUSTMENT') {
      const d = creditAdjustmentRequestDataSchema.safeParse(r.data);
      if (!d.success || (r.status === 'COMPLETED' && usedIds.has(r.id))) return [];
      return [{ id: r.id, ref: r.ref, type: r.type, status: r.status, amountPaise: d.data.amountPaise, loan: openLoans.find((l) => l.id === d.data.toLoanId)?.subHead ?? null }];
    }
    const d = creditRefundRequestDataSchema.safeParse(r.data);
    if (!d.success || r.status === 'COMPLETED') return [];
    return [{ id: r.id, ref: r.ref, type: r.type, status: r.status, amountPaise: d.data.amountPaise, loan: null }];
  });
  return { customer: { cid: customer.cid, branchId: customer.branchId }, balances, history, openLoans, requests: requestsOpen };
}
