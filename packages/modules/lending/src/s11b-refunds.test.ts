// Stage 11 · B — refunds of unmatched gateway payments (prepared by one, decided by another; the OH above the amount;
// sent after approval; confirmed by the webhook; a gateway refusal puts the payment back) and disputes from the webhook.
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, eq, gatewayDisputes, gatewayPayments, gatewayRefunds } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ConflictError, ForbiddenError, ValidationError, updateSetting } from '@mmgc/platform';
import { FakeGateway } from './gateway';
import { listGatewayPayments, receiveRazorpayWebhook } from './online-payments';
import { decideRefund, prepareRefund } from './online-refunds';
import { setupPaymentsWorld, type PaymentsWorld } from './test-support/payments-world';

const SECRET = 'whsec_test_b';
let t: TestDb; let w: PaymentsWorld;
const gw = new FakeGateway();
const send = (o: object, eventId: string) => { const raw = JSON.stringify(o); return receiveRazorpayWebhook(t.db, { rawBody: raw, signature: createHmac('sha256', SECRET).update(raw).digest('hex'), eventId }, SECRET); };
const captured = (id: string, amount: number) => ({ event: 'payment.captured', payload: { payment: { entity: { id, amount, method: 'upi', created_at: Math.floor(Date.now() / 1000), notes: {} } } } });
const gpOf = async (pid: string) => (await t.db.select().from(gatewayPayments).where(eq(gatewayPayments.providerPaymentId, pid)))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
});
afterAll(async () => { await t.drop(); });

describe('Stage 11 · B — refunds', () => {
  it('two people; the OH above the amount; webhook confirms', async () => {
    await send(captured('pay_REFUND0000001', 30000), 'e1');
    await send(captured('pay_REFUND0000002', 900000), 'e2');
    const small = await gpOf('pay_REFUND0000001'); const big = await gpOf('pay_REFUND0000002');
    await expect(prepareRefund(t.db, w.acc1.actor, { gatewayPaymentId: small.id, reason: 'Paid by mistake' })).rejects.toBeInstanceOf(ValidationError);
    await updateSetting(t.db, w.md.actor, 'onlinePayments.refunds', { ohAbovePaise: '500000' });
    const r1 = await prepareRefund(t.db, w.acc1.actor, { gatewayPaymentId: small.id, reason: 'Paid by mistake' });
    expect(r1.ohDecides).toBe(false);
    await expect(prepareRefund(t.db, w.acc2.actor, { gatewayPaymentId: small.id, reason: 'Again' })).rejects.toBeInstanceOf(ConflictError);
    expect((await listGatewayPayments(t.db, w.acc1.actor, 'UNMATCHED')).map((g) => g.id)).toEqual([big.id]);
    await expect(decideRefund(t.db, gw, w.acc1.actor, { id: r1.id, approve: true })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await decideRefund(t.db, gw, w.acc2.actor, { id: r1.id, approve: true })).toEqual({ status: 'SENT' });
    expect(gw.refunds).toEqual([{ paymentId: 'pay_REFUND0000001', amountPaise: 30000n }]);
    const [sent] = await t.db.select().from(gatewayRefunds).where(eq(gatewayRefunds.id, r1.id));
    await send({ event: 'refund.processed', payload: { refund: { entity: { id: sent!.providerRefundId, payment_id: 'pay_REFUND0000001', amount: 30000 } } } }, 'e3');
    expect((await gpOf('pay_REFUND0000001')).status).toBe('REFUNDED');
    expect((await t.db.select().from(gatewayRefunds).where(eq(gatewayRefunds.id, r1.id)))[0]!.status).toBe('DONE');

    const r2 = await prepareRefund(t.db, w.acc1.actor, { gatewayPaymentId: big.id, reason: 'Customer asked' });
    expect(r2.ohDecides).toBe(true);
    await expect(decideRefund(t.db, gw, w.acc2.actor, { id: r2.id, approve: true })).rejects.toBeInstanceOf(ForbiddenError);
    gw.failRefunds = true;
    expect(await decideRefund(t.db, gw, w.oh.actor, { id: r2.id, approve: true })).toMatchObject({ status: 'FAILED' });
    expect((await gpOf('pay_REFUND0000002')).status).toBe('UNMATCHED');
    const r3 = await prepareRefund(t.db, w.acc1.actor, { gatewayPaymentId: big.id, reason: 'Customer asked again' });
    await expect(decideRefund(t.db, gw, w.oh.actor, { id: r3.id, approve: false })).rejects.toBeInstanceOf(ValidationError);
    expect(await decideRefund(t.db, gw, w.oh.actor, { id: r3.id, approve: false, note: 'Place it on the loan instead' })).toEqual({ status: 'REJECTED' });
    expect((await gpOf('pay_REFUND0000002')).status).toBe('UNMATCHED');
  });

  it('a dispute is recorded and sent to Accounts and the OH', async () => {
    await send({ event: 'payment.dispute.created', payload: { dispute: { entity: { id: 'disp_0001', payment_id: 'pay_REFUND0000002', amount: 900000, reason_code: 'fraud' } } } }, 'e4');
    await send({ event: 'payment.dispute.lost', payload: { dispute: { entity: { id: 'disp_0001', payment_id: 'pay_REFUND0000002', amount: 900000, reason_code: 'fraud' } } } }, 'e5');
    const [d] = await t.db.select().from(gatewayDisputes);
    expect(d).toMatchObject({ status: 'LOST', amountPaise: 900000n, gatewayPaymentId: (await gpOf('pay_REFUND0000002')).id });
    const items = await t.db.select().from(actionItems).where(eq(actionItems.kind, 'online.dispute'));
    expect(items.map((i) => i.assigneeRole).sort()).toEqual(['ACCOUNTS', 'ACCOUNTS', 'OH', 'OH']);
  });
});
