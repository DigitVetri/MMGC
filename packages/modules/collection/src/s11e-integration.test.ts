// Stage 11 · E — integration: one customer through online payments and WhatsApp together. A link is made and paid; the
// webhook (signed, replayed) gives one payment that Accounts posts once; the reminder goes by the API with consent; the
// customer replies STOP and the next message stays with staff; a payment on no loan is refunded by two people.
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerPhones, customers, eq, messageTemplates, paymentLinks, payments, reminders, whatsappMessages } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import { FakeGateway, createPaymentLink, decideRefund, listGatewayPayments, postGatewayPayment, prepareRefund, receiveRazorpayWebhook } from '@mmgc/lending';
import { bookedLoan, setupPaymentsWorld, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { lookupHash, updateSetting } from '@mmgc/platform';
import { makeStaff } from '@mmgc/platform/testing';
import { receiveWhatsappWebhook, recordWhatsappConsent, runWhatsappSend, setMetaTemplate, syncMetaTemplates } from './whatsapp';
import { FakeWhatsappSender } from './whatsapp-sender';

const RZP = 'rzp_secret_e'; const META = 'meta_secret_e';
let t: TestDb; let w: PaymentsWorld;
const gw = new FakeGateway(); const wa = new FakeWhatsappSender();
const NOON = new Date(`${todayIST()}T12:00:00+05:30`);
const rzp = (o: object, id: string) => { const raw = JSON.stringify(o); return receiveRazorpayWebhook(t.db, { rawBody: raw, signature: createHmac('sha256', RZP).update(raw).digest('hex'), eventId: id }, RZP); };
const meta = (value: object) => { const raw = JSON.stringify({ entry: [{ changes: [{ value }] }] }); return receiveWhatsappWebhook(t.db, { rawBody: raw, signature: `sha256=${createHmac('sha256', META).update(raw).digest('hex')}` }, META); };

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
});
afterAll(async () => { await t.drop(); });

describe('Stage 11 · E — payments and WhatsApp together', () => {
  it('link → paid → posted once; reminder by API; STOP; refund by two people', async () => {
    const loan = await bookedLoan(t.db, w, { daysAgo: 35 });
    const [c] = await t.db.select().from(customers).where(eq(customers.id, w.customerId));
    await t.db.insert(customerPhones).values({ customerId: c!.id, phone: '9876522222', phoneHash: lookupHash('PHONE', '9876522222'), isPrimary: true, whatsapp: true }).onConflictDoNothing();

    // Online payment.
    await updateSetting(t.db, w.md.actor, 'onlinePayments.links', { amount: 'DUE_NOW', validityDays: 7 });
    const link = await createPaymentLink(t.db, gw, w.ops.actor, { loanId: loan.loanId });
    expect(link.amountPaise > 0n).toBe(true);
    const [pl] = await t.db.select().from(paymentLinks).where(eq(paymentLinks.id, link.id));
    const paid = { event: 'payment_link.paid', payload: { payment: { entity: { id: 'pay_E2E00000000001', amount: Number(link.amountPaise), method: 'upi', created_at: Math.floor(Date.now() / 1000) } },
      payment_link: { entity: { id: pl!.providerLinkId } } } };
    await rzp(paid, 'evt_e1'); await rzp(paid, 'evt_e1');
    const [gp] = await listGatewayPayments(t.db, w.acc1.actor, 'AWAITING_CHECK');
    const posted = await postGatewayPayment(t.db, w.acc1.actor, { id: gp!.id });
    expect((await t.db.select().from(payments).where(eq(payments.id, posted.paymentId)))[0]!.amountPaise).toBe(link.amountPaise);

    // WhatsApp reminder by the API (approved template + Meta + consent).
    await t.db.insert(messageTemplates).values({ kind: 'ON_DUE', language: c!.preferredLanguage, version: 77, body: 'Dear {name}, ₹{amount} is due.', status: 'APPROVED', approvedBy: w.md.id, approvedAt: new Date(), createdBy: w.md.id });
    const [tpl] = await t.db.select().from(messageTemplates).where(eq(messageTemplates.version, 77));
    const addReminder = (day: string) => t.db.insert(reminders).values({ customerId: c!.id, businessDate: day, kinds: ['ON_DUE'], loanIds: [loan.loanId], amountPaise: 100n, breakup: [], language: c!.preferredLanguage,
      templateId: tpl!.id, message: 'Dear …', templateValues: { name: c!.fullName, amount: '1', loans: '', dueDate: '', breakup: '', upiLink: '', collector: '', grams: '' } });
    await addReminder(todayIST());
    const it_ = await makeStaff(t.db, { roles: ['IT_ADMIN'] });
    await setMetaTemplate(t.db, it_.actor, { templateKind: 'ON_DUE', language: c!.preferredLanguage, metaName: 'mmgc_on_due' });
    wa.templates = [{ name: 'mmgc_on_due', language: c!.preferredLanguage, status: 'APPROVED' }];
    await syncMetaTemplates(t.db, wa);
    await recordWhatsappConsent(t.db, w.ops.actor, { cid: c!.cid, given: true });
    expect(await runWhatsappSend(t.db, wa, NOON)).toMatchObject({ sent: 1 });
    expect(wa.sent[0]!.params).toEqual([c!.fullName, '1']);

    // The customer replies STOP; the next message stays with staff.
    expect(await meta({ messages: [{ from: '919876522222', id: 'wamid.E1', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'STOP' } }] })).toEqual({ accepted: true, inbound: 1 });
    const tomorrow = addDays(todayIST(), 1);
    await addReminder(tomorrow);
    expect(await runWhatsappSend(t.db, wa, new Date(`${tomorrow}T12:00:00+05:30`))).toMatchObject({ sent: 0, fallback: 1 });
    const [next] = await t.db.select().from(whatsappMessages).where(eq(whatsappMessages.status, 'FALLBACK'));
    expect(next!.reason).toBe('The customer said no to WhatsApp messages');

    // A payment naming no loan is refunded by two people.
    await updateSetting(t.db, w.md.actor, 'onlinePayments.refunds', { ohAbovePaise: '10000000' });
    await rzp({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_E2E00000000002', amount: 5000, method: 'upi', created_at: Math.floor(Date.now() / 1000), notes: {} } } } }, 'evt_e2');
    const [u] = await listGatewayPayments(t.db, w.acc1.actor, 'UNMATCHED');
    const r = await prepareRefund(t.db, w.acc1.actor, { gatewayPaymentId: u!.id, reason: 'Paid twice' });
    expect(await decideRefund(t.db, gw, w.acc2.actor, { id: r.id, approve: true })).toEqual({ status: 'SENT' });
  });
});
