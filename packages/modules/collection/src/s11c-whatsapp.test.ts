// Stage 11 · C — the send run: API only with an approved Meta template + WhatsApp number + hours + consent + no stop;
// else FALLBACK (the collector's queue keeps the reminder); Meta's numbered variables in order; statuses forward-only;
// a failure goes to Collection; the template sync flags a rejected template to IT.
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, customerPhones, customers, eq, messageTemplates, reminderStops, reminders, whatsappMessages } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { todayIST } from '@mmgc/domain';
import { seedCustomer, setupPaymentsWorld, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { lookupHash, updateSetting } from '@mmgc/platform';
import { receiveWhatsappWebhook, recordWhatsappConsent, runWhatsappSend, setMetaTemplate, syncMetaTemplates } from './whatsapp';
import { FakeWhatsappSender } from './whatsapp-sender';

const SECRET = 'meta_app_secret';
let t: TestDb; let w: PaymentsWorld; let it_: { actor: import('@mmgc/platform').Actor };
const sender = new FakeWhatsappSender();
const NOON = new Date(`${todayIST()}T12:00:00+05:30`);
const NIGHT = new Date(`${todayIST()}T22:00:00+05:30`);
const BODY = 'Dear {name}, ₹{amount} is due on {dueDate} for {loans}. Pay: {upiLink}';

async function customerWithReminder(name: string, phone: string, whatsapp = true) {
  const c = await seedCustomer(t.db, w.branchId, name);
  await t.db.insert(customerPhones).values({ customerId: c.id, phone, phoneHash: lookupHash('PHONE', phone), isPrimary: true, whatsapp });
  const [tpl] = await t.db.select().from(messageTemplates).where(eq(messageTemplates.version, 99));
  const values = { name, loans: 'G-1', amount: '1,200', dueDate: '04-12-2026', breakup: '', upiLink: 'upi://pay?x', collector: '', grams: '' };
  await t.db.insert(reminders).values({ customerId: c.id, businessDate: todayIST(), kinds: ['ON_DUE'], loanIds: [], amountPaise: 120000n, breakup: [], language: 'en', templateId: tpl!.id,
    message: `Dear ${name}, ₹1,200 is due`, templateValues: values });
  return c;
}

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  const { makeStaff } = await import('@mmgc/platform/testing');
  it_ = await makeStaff(t.db, { roles: ['IT_ADMIN'] });
  await t.db.insert(messageTemplates).values({ kind: 'ON_DUE', language: 'en', version: 99, body: BODY, status: 'APPROVED', approvedBy: w.md.id, approvedAt: new Date(), createdBy: w.md.id });
});
afterAll(async () => { await t.drop(); });

describe('Stage 11 · C — WhatsApp sending', () => {
  it('fallback until every rule allows; then the API, in order; statuses; failures', async () => {
    const a = await customerWithReminder('Kumar', '9876500011');
    const b = await customerWithReminder('Lakshmi', '9876500012', false);
    const c = await customerWithReminder('Murugan', '9876500013');
    const d = await customerWithReminder('Selvi', '9876500014');
    await t.db.insert(reminderStops).values({ customerId: d.id, reason: 'DECEASED', createdBy: w.md.id });
    // Night: nothing goes (the stop is final at once).
    expect(await runWhatsappSend(t.db, sender, NIGHT)).toMatchObject({ sent: 0, skipped: 1, waiting: 3 });
    // No Meta template yet → fallback for everyone.
    const first = await runWhatsappSend(t.db, sender, NOON);
    expect(first).toMatchObject({ sent: 0, fallback: 3 });
    const msgs = await t.db.select().from(whatsappMessages);
    expect(msgs.find((m) => m.customerId === a.id)!.params).toEqual(['Kumar', '1,200', '04-12-2026', 'G-1', 'upi://pay?x']);
    expect(msgs.find((m) => m.customerId === a.id)!.reason).toBe('No approved Meta template');
    expect(msgs.find((m) => m.customerId === b.id)!.reason).toBe('No WhatsApp on the primary number');
    void c;
    expect((await t.db.select().from(reminders).where(eq(reminders.customerId, a.id)))[0]!.status).toBe('QUEUED'); // the collector still has it
  });

  it('with an approved template and consent the API sends; forward-only statuses; failure → Collection', async () => {
    await setMetaTemplate(t.db, it_.actor, { templateKind: 'ON_DUE', language: 'en', metaName: 'mmgc_on_due_v1' });
    sender.templates = [{ name: 'mmgc_on_due_v1', language: 'en', status: 'APPROVED' }];
    await syncMetaTemplates(t.db, sender);
    const e = await customerWithReminder('Anand', '9876500021');
    const f = await customerWithReminder('Bala', '9876500022');
    const g = await customerWithReminder('Chitra', '9876500023');
    sender.failFor.add('919876500023');
    const [ce] = await t.db.select({ cid: customers.cid }).from(customers).where(eq(customers.id, e.id));
    await recordWhatsappConsent(t.db, w.ops.actor, { cid: ce!.cid, given: true });
    await updateSetting(t.db, w.md.actor, 'whatsapp.consent', { api: 'RECORDED_CONSENT_ONLY' });
    const r = await runWhatsappSend(t.db, sender, NOON);
    expect(r).toMatchObject({ sent: 1, fallback: 2 });
    expect(sender.sent).toEqual([{ to: '919876500021', metaName: 'mmgc_on_due_v1', language: 'en', params: ['Anand', '1,200', '04-12-2026', 'G-1', 'upi://pay?x'] }]);
    expect((await t.db.select().from(reminders).where(eq(reminders.customerId, e.id)))[0]!.status).toBe('SENT');
    expect((await t.db.select().from(whatsappMessages).where(eq(whatsappMessages.customerId, f.id)))[0]!.reason).toBe('No consent recorded');

    // Statuses: read, then a late "delivered" is ignored.
    const [sent] = await t.db.select().from(whatsappMessages).where(eq(whatsappMessages.customerId, e.id));
    const hook = (statuses: object[]) => { const raw = JSON.stringify({ entry: [{ changes: [{ value: { statuses } }] }] }); return receiveWhatsappWebhook(t.db, { rawBody: raw, signature: `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}` }, SECRET); };
    expect((await receiveWhatsappWebhook(t.db, { rawBody: '{}', signature: 'sha256=00' }, SECRET)).accepted).toBe(false);
    await hook([{ id: sent!.providerMessageId, status: 'read' }]);
    await hook([{ id: sent!.providerMessageId, status: 'delivered' }]);
    expect((await t.db.select().from(whatsappMessages).where(eq(whatsappMessages.id, sent!.id)))[0]!.status).toBe('READ');

    // All customers: Chitra's number fails at WhatsApp → FAILED + a Collection item.
    await updateSetting(t.db, w.md.actor, 'whatsapp.consent', { api: 'ALL_WITH_WHATSAPP' });
    const h = await customerWithReminder('Chitra2', '9876500023');
    void g; void h;
    expect(await runWhatsappSend(t.db, sender, NOON)).toMatchObject({ failed: 1 });
    expect((await t.db.select().from(actionItems).where(eq(actionItems.kind, 'whatsapp.failed'))).length).toBe(1);

    // Meta pauses the template → IT is told.
    sender.templates = [{ name: 'mmgc_on_due_v1', language: 'en', status: 'PAUSED' }];
    await syncMetaTemplates(t.db, sender);
    expect((await t.db.select().from(actionItems).where(eq(actionItems.kind, 'whatsapp.templateRejected'))).map((i) => i.assigneeRole)).toEqual(['IT_ADMIN']);
  });
});
