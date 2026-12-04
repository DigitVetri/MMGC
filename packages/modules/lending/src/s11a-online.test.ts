// Stage 11 · A — links, the webhook (signature, replay, unsigned), Accounts' list, posting exactly once, unmatched
// placed by one person and posted by another.
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, gatewayEvents, gatewayPayments, payments, paymentLinks } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ConflictError, ForbiddenError, ValidationError, updateSetting } from '@mmgc/platform';
import { FakeGateway } from './gateway';
import {
  cancelPaymentLink, createPaymentLink, expirePaymentLinks, listGatewayPayments, placeGatewayPayment, postGatewayPayment, receiveRazorpayWebhook,
} from './online-payments';
import { bookedLoan, setupPaymentsWorld, type PaymentsWorld } from './test-support/payments-world';

const SECRET = 'whsec_test_1234567890';
let t: TestDb; let w: PaymentsWorld; let loan: { loanId: string; subHead: string };
const gw = new FakeGateway();
const body = (o: { event?: string; pay: string; amount: number; linkId?: string; loanId?: string }) => JSON.stringify({
  event: o.event ?? 'payment.captured',
  payload: { payment: { entity: { id: o.pay, amount: o.amount, method: 'upi', created_at: Math.floor(Date.now() / 1000), notes: o.loanId ? { loanId: o.loanId } : {} } },
    ...(o.linkId ? { payment_link: { entity: { id: o.linkId } } } : {}) },
});
const send = (raw: string, eventId: string, sig: string | null = createHmac('sha256', SECRET).update(raw).digest('hex')) =>
  receiveRazorpayWebhook(t.db, { rawBody: raw, signature: sig, eventId }, SECRET);

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  loan = await bookedLoan(t.db, w, { daysAgo: 40 });
});
afterAll(async () => { await t.drop(); });

describe('Stage 11 · A — links', () => {
  it('needs the rules; makes, cancels and expires links', async () => {
    await expect(createPaymentLink(t.db, gw, w.ops.actor, { loanId: loan.loanId, amountPaise: '100000' })).rejects.toBeInstanceOf(ValidationError);
    await updateSetting(t.db, w.md.actor, 'onlinePayments.links', { amount: 'STAFF_ENTERS', validityDays: 7 });
    const a = await createPaymentLink(t.db, gw, w.ops.actor, { loanId: loan.loanId, amountPaise: '100000' });
    expect(a.shortUrl).toMatch(/^https:\/\/rzp\.io\//);
    expect(gw.created[0]!.notes.loanId).toBe(loan.loanId);
    await expect(cancelPaymentLink(t.db, gw, w.acc1.actor, { id: a.id, reason: 'Wrong amount' })).rejects.toBeInstanceOf(ForbiddenError);
    await cancelPaymentLink(t.db, gw, w.oh.actor, { id: a.id, reason: 'Wrong amount' });
    const b = await createPaymentLink(t.db, gw, w.ops.actor, { loanId: loan.loanId, amountPaise: '50000' });
    expect(await expirePaymentLinks(t.db, new Date(Date.now() + 8 * 86_400_000))).toEqual({ expired: 1 });
    const [lb] = await t.db.select().from(paymentLinks).where(eq(paymentLinks.id, b.id));
    expect(lb!.status).toBe('EXPIRED');
  });
});

describe('Stage 11 · A — webhook and posting', () => {
  it('signed once; unsigned rejected; Accounts posts it exactly once', async () => {
    const link = await createPaymentLink(t.db, gw, w.ops.actor, { loanId: loan.loanId, amountPaise: '100000' });
    const [l] = await t.db.select().from(paymentLinks).where(eq(paymentLinks.id, link.id));
    const raw = body({ event: 'payment_link.paid', pay: 'pay_TEST000000001', amount: 100000, linkId: l!.providerLinkId });
    expect(await send(raw, 'evt_1', 'ab'.repeat(32))).toEqual({ accepted: false });
    expect(await send(raw, 'evt_1')).toEqual({ accepted: true, duplicate: false });
    expect(await send(raw, 'evt_1')).toEqual({ accepted: true, duplicate: true });
    // The same payment in another event (payment.captured) adds no second row.
    await send(body({ pay: 'pay_TEST000000001', amount: 100000, loanId: loan.loanId }), 'evt_2');
    const events = await t.db.select().from(gatewayEvents);
    expect(events.map((e) => e.status).sort()).toEqual(['PROCESSED', 'PROCESSED', 'REJECTED']);
    const [gp] = await listGatewayPayments(t.db, w.acc1.actor, 'AWAITING_CHECK');
    expect(gp).toMatchObject({ providerPaymentId: 'pay_TEST000000001', amountPaise: 100000n, subHead: loan.subHead });
    expect((await t.db.select().from(paymentLinks).where(eq(paymentLinks.id, link.id)))[0]!.status).toBe('PAID');
    await expect(postGatewayPayment(t.db, w.ops.actor, { id: gp!.id })).rejects.toBeInstanceOf(ForbiddenError);
    const posted = await postGatewayPayment(t.db, w.acc1.actor, { id: gp!.id });
    await expect(postGatewayPayment(t.db, w.acc2.actor, { id: gp!.id })).rejects.toBeInstanceOf(ConflictError);
    const [p] = await t.db.select().from(payments).where(eq(payments.id, posted.paymentId));
    expect(p).toMatchObject({ amountPaise: 100000n, mode: 'UPI' });
  });

  it('no loan → unmatched; placed by one, posted by another', async () => {
    await send(body({ pay: 'pay_TEST000000002', amount: 20000 }), 'evt_3');
    const [u] = await listGatewayPayments(t.db, w.acc1.actor, 'UNMATCHED');
    expect(u).toMatchObject({ providerPaymentId: 'pay_TEST000000002', why: 'No loan named on the payment' });
    await placeGatewayPayment(t.db, w.acc1.actor, { id: u!.id, subHead: loan.subHead, reason: 'Customer phoned with the UTR' });
    await expect(postGatewayPayment(t.db, w.acc1.actor, { id: u!.id })).rejects.toBeInstanceOf(ForbiddenError);
    await postGatewayPayment(t.db, w.acc2.actor, { id: u!.id });
    const [row] = await t.db.select().from(gatewayPayments).where(eq(gatewayPayments.id, u!.id));
    expect(row).toMatchObject({ status: 'POSTED', placedBy: w.acc1.id, postedBy: w.acc2.id });
    await expect(t.db.update(gatewayPayments).set({ why: 'x' }).where(eq(gatewayPayments.id, u!.id))).rejects.toThrow();
  });
});
