// Stage 11 · B — refunds and disputes of gateway payments (PDF §12.2 "money is always released by Accounts, with a second
// person checking"). Only a payment that is on no loan (UNMATCHED) is refunded here: one Accounts person prepares it with
// a reason, someone else decides (the OH or an MD above onlinePayments.refunds.ohAbovePaise), the gateway is called only
// after approval and outside the transaction, and the refund webhook confirms it. A posted payment is first reversed
// through the 3b reversal request. Disputes the gateway reports are recorded and sent to Accounts and the OH.
import { z } from 'zod';
import { and, desc, eq, gatewayDisputes, gatewayPayments, gatewayRefunds, inArray, type DbOrTx, type Tx } from '@mmgc/db';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, completeActionItemsByDedupeKey, createActionItem, getSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { GatewayError, type PaymentGateway } from './gateway';

const uuid = z.uuid('Choose a payment.');
const reason = z.string().trim().min(5, 'Give a reason (at least 5 characters).').max(300);
const rs = (p: bigint) => (Number(p) / 100).toLocaleString('en-IN');

/** onlinePayments.refund: prepare a full refund of a payment that is on no loan. */
export async function prepareRefund(db: DbOrTx, actor: Actor, input: unknown) {
  assertCan(actor, 'onlinePayments.refund');
  const v = parseInput(z.object({ gatewayPaymentId: uuid, reason }).strict(), input);
  const rules = await getSetting(db, 'onlinePayments.refunds');
  if (!rules) throw new ValidationError('An MD must set who approves refunds, in Settings, before refunds can be made.');
  return db.transaction(async (tx) => {
    const [gp] = await tx.select().from(gatewayPayments).where(eq(gatewayPayments.id, v.gatewayPaymentId)).for('update');
    if (!gp) throw new NotFoundError('That payment was not found.');
    if (gp.status === 'POSTED') throw new ConflictError('This payment is on a loan. Reverse the payment first (a reversal request), then refund.');
    if (gp.status !== 'UNMATCHED') throw new ConflictError('Only a payment that is on no loan can be refunded here.');
    const ohDecides = gp.amountPaise > BigInt(rules.ohAbovePaise);
    const [r] = await tx.insert(gatewayRefunds).values({ gatewayPaymentId: gp.id, amountPaise: gp.amountPaise, reason: v.reason, preparedBy: actor.staffId }).returning({ id: gatewayRefunds.id });
    await tx.update(gatewayPayments).set({ status: 'REFUNDING' }).where(eq(gatewayPayments.id, gp.id));
    await completeActionItemsByDedupeKey(tx, `online.toCheck:${gp.id}`);
    await createActionItem(tx, { kind: 'online.refundToDecide', assigneeRole: ohDecides ? 'OH' : 'ACCOUNTS', entityType: 'gateway_refund', entityId: r!.id,
      href: `/payments/refunds#rf-${r!.id}`, params: { amount: rs(gp.amountPaise) }, dedupeKey: `online.refundToDecide:${r!.id}` });
    await recordAudit(tx, { actorStaffId: actor.staffId, ip: actor.ip ?? null, action: 'onlinePayments.refundPrepare', entityType: 'gateway_refund', entityId: r!.id, after: { amountPaise: gp.amountPaise.toString(), reason: v.reason } });
    return { id: r!.id, ohDecides };
  });
}

/**
 * onlinePayments.refundDecide: someone other than the preparer approves or rejects (the OH or an MD above the amount).
 * On approval the gateway is asked to refund after the decision is saved; a gateway refusal marks the refund FAILED and the
 * payment goes back to the list.
 */
export async function decideRefund(db: DbOrTx, gw: PaymentGateway | null, actor: Actor, input: unknown) {
  assertCan(actor, 'onlinePayments.refundDecide');
  const v = parseInput(z.object({ id: uuid, approve: z.boolean(), note: z.string().trim().max(300).optional() }).strict(), input);
  if (v.approve && !gw) throw new ValidationError('The payment gateway is not set up yet.');
  const rules = await getSetting(db, 'onlinePayments.refunds');
  if (!rules) throw new ValidationError('An MD must set who approves refunds, in Settings.');
  const r = await db.transaction(async (tx) => {
    const [x] = await tx.select().from(gatewayRefunds).where(eq(gatewayRefunds.id, v.id)).for('update');
    if (!x || x.status !== 'PREPARED') throw new ConflictError('This refund is not waiting for a decision.');
    if (x.preparedBy === actor.staffId) throw new ForbiddenError('You prepared this refund; someone else must decide it.');
    if (x.amountPaise > BigInt(rules.ohAbovePaise) && !actor.roles.some((r) => r === 'OH' || r === 'MD')) throw new ForbiddenError('A refund of this size is decided by the OH or an MD.');
    if (!v.approve && !v.note) throw new ValidationError('Say why it is rejected.', { note: 'Say why it is rejected.' });
    await tx.update(gatewayRefunds).set({ status: v.approve ? 'APPROVED' : 'REJECTED', decidedBy: actor.staffId, decisionNote: v.note ?? null, decidedAt: new Date() }).where(eq(gatewayRefunds.id, x.id));
    if (!v.approve) await tx.update(gatewayPayments).set({ status: 'UNMATCHED' }).where(eq(gatewayPayments.id, x.gatewayPaymentId));
    await completeActionItemsByDedupeKey(tx, `online.refundToDecide:${x.id}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, ip: actor.ip ?? null, action: v.approve ? 'onlinePayments.refundApprove' : 'onlinePayments.refundReject', entityType: 'gateway_refund', entityId: x.id, after: { note: v.note ?? null } });
    const [gp] = await tx.select({ providerPaymentId: gatewayPayments.providerPaymentId }).from(gatewayPayments).where(eq(gatewayPayments.id, x.gatewayPaymentId));
    return { ...x, providerPaymentId: gp!.providerPaymentId };
  });
  if (!v.approve) return { status: 'REJECTED' as const };
  return sendRefund(db, gw!, r.id);
}

/** Calls the gateway for an APPROVED refund (outside any transaction) and records the answer. */
export async function sendRefund(db: DbOrTx, gw: PaymentGateway, refundId: string) {
  const [x] = await db.select({ r: gatewayRefunds, providerPaymentId: gatewayPayments.providerPaymentId }).from(gatewayRefunds)
    .innerJoin(gatewayPayments, eq(gatewayPayments.id, gatewayRefunds.gatewayPaymentId)).where(and(eq(gatewayRefunds.id, refundId), eq(gatewayRefunds.status, 'APPROVED')));
  if (!x) throw new ConflictError('This refund is not waiting to be sent.');
  try {
    const sent = await gw.refund(x.providerPaymentId, x.r.amountPaise, { refundId });
    await db.update(gatewayRefunds).set({ status: 'SENT', providerRefundId: sent.id }).where(and(eq(gatewayRefunds.id, refundId), eq(gatewayRefunds.status, 'APPROVED')));
    return { status: 'SENT' as const };
  } catch (e) {
    if (!(e instanceof GatewayError)) throw e;
    await db.transaction(async (tx) => {
      await tx.update(gatewayRefunds).set({ status: 'FAILED', error: e.message }).where(eq(gatewayRefunds.id, refundId));
      await tx.update(gatewayPayments).set({ status: 'UNMATCHED' }).where(eq(gatewayPayments.id, x.r.gatewayPaymentId));
    });
    return { status: 'FAILED' as const, error: e.message };
  }
}

/** refund.processed / refund.failed from the webhook. */
export async function refundEvent(tx: Tx, event: string, providerRefundId: string) {
  const [x] = await tx.select().from(gatewayRefunds).where(eq(gatewayRefunds.providerRefundId, providerRefundId)).for('update');
  if (!x || x.status !== 'SENT') return;
  if (event === 'refund.processed') {
    await tx.update(gatewayRefunds).set({ status: 'DONE', doneAt: new Date() }).where(eq(gatewayRefunds.id, x.id));
    await tx.update(gatewayPayments).set({ status: 'REFUNDED' }).where(eq(gatewayPayments.id, x.gatewayPaymentId));
  } else if (event === 'refund.failed') {
    await tx.update(gatewayRefunds).set({ status: 'FAILED', error: 'The gateway could not refund it.' }).where(eq(gatewayRefunds.id, x.id));
    await tx.update(gatewayPayments).set({ status: 'UNMATCHED' }).where(eq(gatewayPayments.id, x.gatewayPaymentId));
  }
}

/** payment.dispute.* from the webhook: recorded; a new one goes to Accounts and the OH. */
export async function disputeEvent(tx: Tx, status: 'OPEN' | 'UNDER_REVIEW' | 'WON' | 'LOST' | 'CLOSED', d: { id: string; paymentId: string; amountPaise: string; reasonCode: string | null }) {
  const [gp] = await tx.select({ id: gatewayPayments.id }).from(gatewayPayments).where(eq(gatewayPayments.providerPaymentId, d.paymentId));
  const [row] = await tx.insert(gatewayDisputes).values({ providerDisputeId: d.id, providerPaymentId: d.paymentId, gatewayPaymentId: gp?.id ?? null, amountPaise: BigInt(d.amountPaise), reasonCode: d.reasonCode, status })
    .onConflictDoUpdate({ target: gatewayDisputes.providerDisputeId, set: { status, updatedAt: new Date() } }).returning({ id: gatewayDisputes.id });
  for (const role of ['ACCOUNTS', 'OH'] as const) {
    await createActionItem(tx, { kind: 'online.dispute', assigneeRole: role, entityType: 'gateway_dispute', entityId: row!.id, href: `/payments/refunds#dp-${row!.id}`,
      params: { amount: rs(BigInt(d.amountPaise)), status }, dedupeKey: `online.dispute:${row!.id}:${status}:${role}` });
  }
}

export async function listRefunds(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'onlinePayments.view');
  const refunds = await db.select({ r: gatewayRefunds, providerPaymentId: gatewayPayments.providerPaymentId }).from(gatewayRefunds)
    .innerJoin(gatewayPayments, eq(gatewayPayments.id, gatewayRefunds.gatewayPaymentId)).orderBy(desc(gatewayRefunds.createdAt)).limit(300);
  const disputes = await db.select().from(gatewayDisputes).where(inArray(gatewayDisputes.status, ['OPEN', 'UNDER_REVIEW', 'LOST', 'WON', 'CLOSED'])).orderBy(desc(gatewayDisputes.updatedAt)).limit(300);
  return { refunds, disputes };
}
