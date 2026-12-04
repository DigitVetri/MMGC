// Stage 11 · A — payment links, the gateway webhook and the payments it confirms (PDF §1 "payments posted and receipted
// without staff", §3 "a person reviews a daily list", §10.1 steps 3–4). A payment the gateway confirms is stored once
// (by its provider id) and lands on Accounts' list; one Accounts tick posts it through the 3b payment (mode UPI, the
// provider payment id as its reference — one live payment per reference), so it can never post twice. A payment with
// no live loan is UNMATCHED: one Accounts person places it on a loan with a reason, another posts it.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { and, customers, desc, eq, gatewayEvents, gatewayPayments, inArray, loans, lt, paymentLinks, sql, type Db, type DbOrTx } from '@mmgc/db';
import { EXCESS_CHOICES, disputeStatusOf, isCapturedPaymentEvent, razorpayEventFacts, todayIST, type GatewayEventFacts } from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, branchScope, can, completeActionItemsByDedupeKey, createActionItem, getSetting,
  parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { loanDues } from './dues-provider';
import { GatewayError, verifyRazorpaySignature, type PaymentGateway } from './gateway';
import { expectedSplitOf, postPaymentInTx, quotePayment } from './payments';
import { disputeEvent, refundEvent } from './online-refunds';
import { servicingLoan } from './servicing-state';

const uuid = z.uuid('Choose a payment.');
const reason = z.string().trim().min(5, 'Give a reason (at least 5 characters).').max(300);

// ---------------------------------------------------------------- links

const createLinkSchema = z.object({ loanId: uuid, amountPaise: z.string().regex(/^\d{1,13}$/).nullable().optional() }).strict();

/** paymentLinks.create: a link for one loan (amount per onlinePayments.links); the gateway call is made before the row. */
export async function createPaymentLink(db: DbOrTx, gw: PaymentGateway | null, actor: Actor, input: unknown, now = new Date()) {
  assertCan(actor, 'paymentLinks.create');
  const v = parseInput(createLinkSchema, input);
  const rules = await getSetting(db, 'onlinePayments.links');
  if (!rules) throw new ValidationError('An MD must set the payment link rules in Settings before links can be sent.');
  if (!gw) throw new ValidationError('The payment gateway is not set up yet.');
  const l = await servicingLoan(db, v.loanId);
  if (!can(actor, 'paymentLinks.create', { branchId: l.branchId })) throw new NotFoundError('That loan was not found.');
  if (l.status === 'CLOSED') throw new ConflictError('This loan is closed.');
  let amount: bigint;
  if (rules.amount === 'DUE_NOW') {
    amount = (await loanDues(db, l.id, todayIST(now))).totalDuePaise;
    if (amount <= 0n) throw new ConflictError('Nothing is due on this loan today.');
  } else {
    if (!v.amountPaise || BigInt(v.amountPaise) <= 0n) throw new ValidationError('Enter the amount.', { amountPaise: 'Enter the amount.' });
    amount = BigInt(v.amountPaise);
  }
  const id = randomUUID();
  const expiresAt = new Date(now.getTime() + rules.validityDays * 86_400_000);
  let link: { id: string; shortUrl: string };
  try {
    link = await gw.createPaymentLink({ amountPaise: amount, referenceId: id.replace(/-/g, '').slice(0, 30), description: `Loan ${l.subHead}`, expireBy: expiresAt,
      customer: { name: l.customerName, contact: null }, notes: { loanId: l.id, linkId: id } });
  } catch (e) {
    if (e instanceof GatewayError) throw new ConflictError(e.message);
    throw e;
  }
  await db.insert(paymentLinks).values({ id, loanId: l.id, customerId: l.customerId, amountPaise: amount, provider: gw.provider, providerLinkId: link.id, shortUrl: link.shortUrl, expiresAt, createdBy: actor.staffId });
  await recordAudit(db, { actorStaffId: actor.staffId, ip: actor.ip ?? null, action: 'paymentLinks.create', entityType: 'payment_link', entityId: id, after: { loanId: l.id, amountPaise: amount.toString() } });
  return { id, shortUrl: link.shortUrl, amountPaise: amount, expiresAt };
}

/** The link's creator, the OH or an MD cancels it with a reason (DV 11.029). */
export async function cancelPaymentLink(db: DbOrTx, gw: PaymentGateway | null, actor: Actor, input: unknown) {
  assertCan(actor, 'paymentLinks.create');
  const v = parseInput(z.object({ id: uuid, reason }).strict(), input);
  const [l] = await db.select().from(paymentLinks).where(eq(paymentLinks.id, v.id));
  if (!l) throw new NotFoundError('That link was not found.');
  if (l.createdBy !== actor.staffId && !actor.roles.some((r) => r === 'OH' || r === 'MD')) throw new ForbiddenError('Only whoever made the link, the OH or an MD can cancel it.');
  if (l.status !== 'ACTIVE') throw new ConflictError('This link is no longer open.');
  if (gw) { try { await gw.cancelPaymentLink(l.providerLinkId); } catch (e) { if (e instanceof GatewayError) throw new ConflictError(e.message); throw e; } }
  const [u] = await db.update(paymentLinks).set({ status: 'CANCELLED', cancelledBy: actor.staffId, cancelReason: v.reason, closedAt: new Date() })
    .where(and(eq(paymentLinks.id, l.id), eq(paymentLinks.status, 'ACTIVE'))).returning({ id: paymentLinks.id });
  if (!u) throw new ConflictError('This link is no longer open.');
  await recordAudit(db, { actorStaffId: actor.staffId, ip: actor.ip ?? null, action: 'paymentLinks.cancel', entityType: 'payment_link', entityId: l.id, after: { reason: v.reason } });
}

/** Worker: open links past their time close as EXPIRED. */
export async function expirePaymentLinks(db: DbOrTx, now = new Date()) {
  const r = await db.update(paymentLinks).set({ status: 'EXPIRED', closedAt: now }).where(and(eq(paymentLinks.status, 'ACTIVE'), lt(paymentLinks.expiresAt, now))).returning({ id: paymentLinks.id });
  return { expired: r.length };
}

export async function listPaymentLinks(db: DbOrTx, actor: Actor, query: { loanId?: string } = {}) {
  assertCan(actor, 'paymentLinks.create');
  const b = branchScope(actor, 'paymentLinks.create');
  return db.select({
    id: paymentLinks.id, loanId: paymentLinks.loanId, subHead: loans.subHead, cid: customers.cid, amountPaise: paymentLinks.amountPaise, shortUrl: paymentLinks.shortUrl,
    status: paymentLinks.status, expiresAt: paymentLinks.expiresAt, createdAt: paymentLinks.createdAt, createdBy: paymentLinks.createdBy, cancelReason: paymentLinks.cancelReason,
  }).from(paymentLinks).innerJoin(loans, eq(loans.id, paymentLinks.loanId)).innerJoin(customers, eq(customers.id, paymentLinks.customerId))
    .where(and(b ? eq(customers.branchId, b) : undefined, query.loanId ? eq(paymentLinks.loanId, query.loanId) : undefined))
    .orderBy(desc(paymentLinks.createdAt)).limit(300);
}

// ---------------------------------------------------------------- webhook

/**
 * The webhook route: a bad or missing signature is stored REJECTED and never processed; a signed event is stored once
 * by its provider id (a replay is a no-op) and processed at once (the drain job retries anything left RECEIVED).
 */
export async function receiveRazorpayWebhook(db: Db, input: { rawBody: string; signature: string | null; eventId: string | null }, secret = process.env.RAZORPAY_WEBHOOK_SECRET) {
  const signed = verifyRazorpaySignature(input.rawBody, input.signature, secret);
  let facts: GatewayEventFacts | null = null;
  try { facts = razorpayEventFacts(JSON.parse(input.rawBody)); } catch { facts = null; }
  const eventId = (input.eventId ?? '').slice(0, 100) || `nohdr:${facts?.providerPaymentId ?? randomUUID()}:${facts?.event ?? ''}`;
  if (!signed || !facts) {
    await db.insert(gatewayEvents).values({ provider: 'RAZORPAY', providerEventId: eventId, event: facts?.event ?? 'unreadable', status: 'REJECTED', error: signed ? 'Unreadable body' : 'Bad or missing signature' });
    return { accepted: false as const };
  }
  const [row] = await db.insert(gatewayEvents).values({
    provider: 'RAZORPAY', providerEventId: eventId, event: facts.event, status: 'RECEIVED', providerPaymentId: facts.providerPaymentId, amountPaise: facts.amountPaise,
    facts: JSON.stringify({ ...facts, amountPaise: facts.amountPaise?.toString() ?? null, capturedAt: facts.capturedAt?.toISOString() ?? null,
      dispute: facts.dispute ? { ...facts.dispute, amountPaise: facts.dispute.amountPaise.toString() } : null }),
  }).onConflictDoNothing().returning({ id: gatewayEvents.id });
  if (!row) return { accepted: true as const, duplicate: true };
  await processGatewayEvent(db, row.id);
  return { accepted: true as const, duplicate: false };
}

/** One stored event → at most one gateway payment (by provider payment id) on Accounts' list. */
export async function processGatewayEvent(db: Db, eventId: string) {
  await db.transaction(async (tx) => {
    const [e] = await tx.select().from(gatewayEvents).where(and(eq(gatewayEvents.id, eventId), eq(gatewayEvents.status, 'RECEIVED'))).for('update');
    if (!e) return;
    const f = JSON.parse(e.facts ?? '{}') as {
      event: string; providerPaymentId: string | null; amountPaise: string | null; method: string | null; capturedAt: string | null; providerLinkId: string | null; loanId: string | null;
      providerRefundId: string | null; dispute: { id: string; paymentId: string; amountPaise: string; reasonCode: string | null } | null;
    };
    if (f.event.startsWith('refund.') && f.providerRefundId) {
      await refundEvent(tx, f.event, f.providerRefundId);
      await tx.update(gatewayEvents).set({ status: 'PROCESSED', processedAt: new Date() }).where(eq(gatewayEvents.id, e.id));
      return;
    }
    if (disputeStatusOf(f.event) && f.dispute) {
      await disputeEvent(tx, disputeStatusOf(f.event)!, f.dispute);
      await tx.update(gatewayEvents).set({ status: 'PROCESSED', processedAt: new Date() }).where(eq(gatewayEvents.id, e.id));
      return;
    }
    if (!isCapturedPaymentEvent(f.event) || !f.providerPaymentId || !f.amountPaise) {
      await tx.update(gatewayEvents).set({ status: 'IGNORED', processedAt: new Date() }).where(eq(gatewayEvents.id, e.id));
      return;
    }
    const [link] = f.providerLinkId ? await tx.select().from(paymentLinks).where(eq(paymentLinks.providerLinkId, f.providerLinkId)).for('update') : [];
    const loanId = link?.loanId ?? f.loanId;
    const [loan] = loanId ? await tx.select({ id: loans.id, status: loans.status, subHead: loans.subHead }).from(loans).where(eq(loans.id, loanId)) : [];
    const why = !loan ? 'No loan named on the payment' : loan.status === 'CLOSED' ? `Loan ${loan.subHead} is closed` : null;
    const id = randomUUID();
    const [gp] = await tx.insert(gatewayPayments).values({
      id, provider: e.provider, providerPaymentId: f.providerPaymentId, amountPaise: BigInt(f.amountPaise), method: f.method, capturedAt: f.capturedAt ? new Date(f.capturedAt) : e.receivedAt,
      linkId: link?.id ?? null, loanId: loan?.id ?? null, status: why ? 'UNMATCHED' : 'AWAITING_CHECK', why,
    }).onConflictDoNothing().returning({ id: gatewayPayments.id });
    if (gp && link?.status === 'ACTIVE') await tx.update(paymentLinks).set({ status: 'PAID', closedAt: new Date() }).where(eq(paymentLinks.id, link.id));
    if (gp) {
      await createActionItem(tx, { kind: 'online.toCheck', assigneeRole: 'ACCOUNTS', entityType: 'gateway_payment', entityId: id, href: `/payments/online#gp-${id}`,
        params: { amount: (Number(f.amountPaise) / 100).toLocaleString('en-IN'), what: why ?? loan!.subHead }, dedupeKey: `online.toCheck:${id}` });
    }
    await tx.update(gatewayEvents).set({ status: 'PROCESSED', processedAt: new Date() }).where(eq(gatewayEvents.id, e.id));
  });
}

/** Worker: anything left RECEIVED (a crash between the insert and processing). */
export async function drainGatewayEvents(db: Db) {
  const left = await db.select({ id: gatewayEvents.id }).from(gatewayEvents).where(eq(gatewayEvents.status, 'RECEIVED')).limit(500);
  let failed = 0;
  for (const e of left) {
    try { await processGatewayEvent(db, e.id); } catch (err) {
      failed += 1;
      await db.update(gatewayEvents).set({ status: 'FAILED', error: String((err as Error).message).slice(0, 300), processedAt: new Date() }).where(and(eq(gatewayEvents.id, e.id), eq(gatewayEvents.status, 'RECEIVED')));
    }
  }
  return { processed: left.length - failed, failed };
}

// ---------------------------------------------------------------- Accounts

export type GatewayPaymentRow = Awaited<ReturnType<typeof listGatewayPayments>>[number];
export async function listGatewayPayments(db: DbOrTx, actor: Actor, status: 'AWAITING_CHECK' | 'UNMATCHED' | 'POSTED') {
  assertCan(actor, 'onlinePayments.view');
  const b = branchScope(actor, 'onlinePayments.view');
  const rows = await db.select({
    id: gatewayPayments.id, providerPaymentId: gatewayPayments.providerPaymentId, amountPaise: gatewayPayments.amountPaise, method: gatewayPayments.method,
    capturedAt: gatewayPayments.capturedAt, status: gatewayPayments.status, why: gatewayPayments.why, loanId: gatewayPayments.loanId, subHead: loans.subHead, cid: customers.cid,
    branchId: customers.branchId, placedBy: gatewayPayments.placedBy, placeReason: gatewayPayments.placeReason, paymentId: gatewayPayments.paymentId, postedAt: gatewayPayments.postedAt,
  }).from(gatewayPayments).leftJoin(loans, eq(loans.id, gatewayPayments.loanId)).leftJoin(customers, eq(customers.id, loans.customerId))
    .where(eq(gatewayPayments.status, status)).orderBy(status === 'POSTED' ? desc(gatewayPayments.postedAt) : gatewayPayments.capturedAt).limit(300);
  // Unplaced payments have no branch yet: every Accounts person sees them.
  return rows.filter((r) => !b || !r.branchId || r.branchId === b);
}

/** onlinePayments.post: place an UNMATCHED payment on a live loan, with a reason; someone else posts it. */
export async function placeGatewayPayment(db: DbOrTx, actor: Actor, input: unknown) {
  assertCan(actor, 'onlinePayments.post');
  const v = parseInput(z.object({ id: uuid, subHead: z.string().trim().min(3).max(40), reason }).strict(), input);
  await db.transaction(async (tx) => {
    const [gp] = await tx.select().from(gatewayPayments).where(eq(gatewayPayments.id, v.id)).for('update');
    if (!gp || gp.status !== 'UNMATCHED') throw new ConflictError('This payment is not waiting to be placed.');
    const [loan] = await tx.select({ id: loans.id, status: loans.status }).from(loans).where(eq(loans.subHead, v.subHead.toUpperCase()));
    if (!loan) throw new ValidationError('No loan has that number.', { subHead: 'No loan has that number.' });
    if (loan.status === 'CLOSED') throw new ConflictError('That loan is closed.');
    await tx.update(gatewayPayments).set({ status: 'AWAITING_CHECK', loanId: loan.id, placedBy: actor.staffId, placeReason: v.reason }).where(eq(gatewayPayments.id, gp.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, ip: actor.ip ?? null, action: 'onlinePayments.place', entityType: 'gateway_payment', entityId: gp.id, after: { loanId: loan.id, reason: v.reason } });
  });
}

/** onlinePayments.post: one Accounts tick posts it (today's date) through the 3b payment; at most once. */
export async function postGatewayPayment(db: DbOrTx, actor: Actor, input: unknown) {
  assertCan(actor, 'onlinePayments.post');
  const v = parseInput(z.object({ id: uuid, excessChoice: z.enum(EXCESS_CHOICES).nullable().optional() }).strict(), input);
  return db.transaction(async (tx) => {
    const [gp] = await tx.select().from(gatewayPayments).where(eq(gatewayPayments.id, v.id)).for('update');
    if (!gp || gp.status !== 'AWAITING_CHECK' || !gp.loanId) throw new ConflictError('This payment is not waiting to be posted.');
    if (gp.placedBy === actor.staffId) throw new ForbiddenError('You placed this payment on the loan; another Accounts person must post it.');
    const q = await quotePayment(tx, actor, { loanId: gp.loanId, amountPaise: gp.amountPaise.toString(), excessChoice: v.excessChoice ?? null });
    const expectedSplit = expectedSplitOf(q);
    if (!expectedSplit) throw new ValidationError('This pays more than is due: choose what happens to the rest.', { excessChoice: 'Choose what happens to the rest.' });
    const posted = await postPaymentInTx(tx, actor, { loanId: gp.loanId, amountPaise: gp.amountPaise.toString(), mode: 'UPI', reference: gp.providerPaymentId, expectedSplit, excessChoice: v.excessChoice ?? null });
    await tx.update(gatewayPayments).set({ status: 'POSTED', paymentId: posted.paymentId, postedBy: actor.staffId, postedAt: new Date() }).where(eq(gatewayPayments.id, gp.id));
    await completeActionItemsByDedupeKey(tx, `online.toCheck:${gp.id}`);
    return { paymentId: posted.paymentId };
  });
}

/** For the counts on the page. */
export async function onlinePaymentCounts(db: DbOrTx) {
  const r = await db.select({ status: gatewayPayments.status, c: sql<number>`count(*)::int` }).from(gatewayPayments).where(inArray(gatewayPayments.status, ['AWAITING_CHECK', 'UNMATCHED'])).groupBy(gatewayPayments.status);
  return Object.fromEntries(r.map((x) => [x.status, x.c])) as Partial<Record<'AWAITING_CHECK' | 'UNMATCHED', number>>;
}
