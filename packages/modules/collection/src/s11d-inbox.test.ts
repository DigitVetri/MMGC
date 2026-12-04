// Stage 11 · D — inbound messages: stored once, matched by phone, routed per whatsapp.routing (unset → OH), STOP / YES
// change consent, media fetched by the worker and filed by Operations as the customer's document, replies only inside
// 24 hours and never with an identity number.
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerPhones, customers, documents, eq, whatsappConsents, whatsappInbound } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { memoryS3 } from '@mmgc/kyc/testing';
import { seedCustomer, setupPaymentsWorld, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { TINY_PNG } from '@mmgc/lending/testing/part-release-photo';
import { ConflictError, ValidationError, lookupHash, updateSetting } from '@mmgc/platform';
import { receiveWhatsappWebhook } from './whatsapp';
import { fetchInboundMedia, fileInboundDocument, markInboundDone, replyToInbound, whatsappInbox } from './whatsapp-inbox';
import { FakeWhatsappSender } from './whatsapp-sender';

const SECRET = 'meta_secret_d';
let t: TestDb; let w: PaymentsWorld; let cid: string; let customerId: string;
const sender = new FakeWhatsappSender();
const { s3 } = memoryS3();
let n = 0;
const hook = (messages: object[]) => {
  const raw = JSON.stringify({ entry: [{ changes: [{ value: { messages } }] }] });
  return receiveWhatsappWebhook(t.db, { rawBody: raw, signature: `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}` }, SECRET);
};
const msg = (from: string, o: object) => ({ from, id: `wamid.IN${++n}`, timestamp: String(Math.floor(Date.now() / 1000)), ...o });

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  const c = await seedCustomer(t.db, w.branchId, 'Kavitha');
  customerId = c.id;
  cid = (await t.db.select({ cid: customers.cid }).from(customers).where(eq(customers.id, c.id)))[0]!.cid;
  await t.db.insert(customerPhones).values({ customerId, phone: '9876511111', phoneHash: lookupHash('PHONE', '9876511111'), isPrimary: true, whatsapp: true });
});
afterAll(async () => { await t.drop(); });

describe('Stage 11 · D — WhatsApp inbox', () => {
  it('stored once, matched, routed; STOP / YES; unknown sender unlinked', async () => {
    const m1 = msg('919876511111', { type: 'text', text: { body: 'What is my due balance?' } });
    expect(await hook([m1])).toEqual({ accepted: true, inbound: 1 });
    expect(await hook([m1])).toEqual({ accepted: true, inbound: 0 });
    const [row] = await t.db.select().from(whatsappInbound).where(eq(whatsappInbound.providerMessageId, m1.id));
    expect(row).toMatchObject({ customerId, team: 'PAYMENTS', assigneeRole: 'OH' });
    await updateSetting(t.db, w.md.actor, 'whatsapp.routing', { PAYMENTS: 'ACCOUNTS', DOCUMENTS: 'OPERATIONS', COMPLAINTS: 'OH', GENERAL: 'OPERATIONS' });
    await hook([msg('919800000000', { type: 'text', text: { body: 'I want to complain about the branch' } }), msg('919876511111', { type: 'text', text: { body: 'stop' } })]);
    const all = await t.db.select().from(whatsappInbound);
    expect(all.find((x) => x.fromPhone === '919800000000')).toMatchObject({ customerId: null, team: 'COMPLAINTS', complaintWords: true, assigneeRole: 'OH' });
    expect((await t.db.select().from(whatsappConsents).where(eq(whatsappConsents.customerId, customerId))).map((c) => [c.given, c.source])).toEqual([[false, 'STOP']]);
    expect((await whatsappInbox(t.db, w.acc1.actor)).length).toBe(0); // the first one went to the OH before routing was set
    expect((await whatsappInbox(t.db, w.oh.actor)).length).toBe(2);
  });

  it('a photo is fetched by the worker and filed by Operations; replies inside 24 hours, no identity numbers', async () => {
    sender.media.set('media-1', { bytes: TINY_PNG, mime: 'image/png' });
    const m = msg('919876511111', { type: 'image', image: { id: 'media-1', mime_type: 'image/png', caption: 'my PAN card' } });
    await hook([m]);
    const [row] = await t.db.select().from(whatsappInbound).where(eq(whatsappInbound.providerMessageId, m.id));
    expect(row).toMatchObject({ team: 'DOCUMENTS', assigneeRole: 'OPERATIONS' });
    await expect(fileInboundDocument(t.db, s3, w.ops.actor, { id: row!.id, type: 'PAN', cid })).rejects.toBeInstanceOf(ConflictError);
    expect(await fetchInboundMedia(t.db, s3, sender)).toEqual({ fetched: 1 });
    const doc = await fileInboundDocument(t.db, s3, w.ops.actor, { id: row!.id, type: 'PAN', cid });
    const [d] = await t.db.select().from(documents).where(eq(documents.id, doc.documentId));
    expect(d).toMatchObject({ customerId, type: 'PAN' });
    expect((await t.db.select().from(whatsappInbound).where(eq(whatsappInbound.id, row!.id)))[0]!.status).toBe('FILED');

    await expect(replyToInbound(t.db, sender, w.ops.actor, { id: row!.id, text: 'Your PAN ABCPE1234F is noted' })).rejects.toBeInstanceOf(ValidationError);
    await expect(replyToInbound(t.db, sender, w.ops.actor, { id: row!.id, text: 'Account 123456789012345 credited' })).rejects.toBeInstanceOf(ValidationError);
    await replyToInbound(t.db, sender, w.ops.actor, { id: row!.id, text: 'Thank you, we have filed it.' });
    expect(sender.texts).toEqual([{ to: '919876511111', text: 'Thank you, we have filed it.' }]);
    await expect(replyToInbound(t.db, sender, w.ops.actor, { id: row!.id, text: 'Later' }, new Date(Date.now() + 25 * 3_600_000))).rejects.toBeInstanceOf(ConflictError);

    const [gen] = (await whatsappInbox(t.db, w.oh.actor)).filter((x) => x.m.team === 'COMPLAINTS');
    await markInboundDone(t.db, w.oh.actor, gen!.m.id);
    await expect(markInboundDone(t.db, w.oh.actor, gen!.m.id)).rejects.toBeInstanceOf(ConflictError);
  });
});
