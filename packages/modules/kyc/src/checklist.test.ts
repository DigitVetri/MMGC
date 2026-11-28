import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { auditLog, branches, customerChecklistItems, customerEvents, customerPhones, customers, eq } from '@mmgc/db';
import { ForbiddenError, NotFoundError, ValidationError, updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import {
  getCustomerChecklist, getDocumentContact, markChecklistItem, missingChecklistLabels, missingItemsWhatsAppLink, recordDocumentsRequested, whatsAppLink,
} from './checklist';
import { uploadCustomerDocument } from './documents';
import { memoryS3, SAMPLE } from './testing/memory-s3';

let t: TestDb;
let ops: TestStaff;
let md: TestStaff;
let collector: TestStaff;
let custId: string;
let b2CustId: string;
const { s3 } = memoryS3();

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Arun Ops' });
  md = await makeStaff(t.db, { roles: ['MD'] });
  collector = await makeStaff(t.db, { roles: ['COLLECTION'] });
  const [b2] = await t.db.insert(branches).values({ code: 'B2', name: 'Tiruppur' }).returning();
  const [c] = await t.db.insert(customers).values({
    cid: 'CID7001', branchId: ops.actor.branchId, fullName: 'Kumar', nameNormalised: 'kumar', preferredLanguage: 'en',
  }).returning();
  const [c2] = await t.db.insert(customers).values({ cid: 'CID7002', branchId: b2!.id, fullName: 'Selvi', nameNormalised: 'selvi' }).returning();
  custId = c!.id;
  b2CustId = c2!.id;
  await t.db.insert(customerPhones).values([
    { customerId: custId, phone: '9876543210', phoneHash: 'a'.repeat(64), isPrimary: true, whatsapp: false },
    { customerId: custId, phone: '9123456780', phoneHash: 'b'.repeat(64), isPrimary: false, whatsapp: true },
  ]);
});
afterAll(async () => { await t.drop(); });

describe('getCustomerChecklist', () => {
  it('shows the template with nothing marked yet', async () => {
    const v = await getCustomerChecklist(t.db, ops.actor, custId, 'REGISTRATION');
    expect(v.label).toBe('Registration');
    expect(v.items.map((i) => [i.code, i.status, i.required, i.hasDocument])).toEqual([
      ['AADHAAR', 'NOT_MARKED', true, false], ['PAN', 'NOT_MARKED', false, false], ['PHOTO', 'NOT_MARKED', true, false],
      ['PASSBOOK', 'NOT_MARKED', false, false],
    ]);
    expect(missingChecklistLabels(v)).toEqual(['Aadhaar', 'Photo']);
    expect(missingChecklistLabels(v, { includeOptional: true })).toEqual(['Aadhaar', 'PAN card', 'Photo', 'Bank passbook or cancelled cheque']);
  });

  it('is branch-scoped and knows only configured request types', async () => {
    await expect(getCustomerChecklist(t.db, ops.actor, b2CustId, 'REGISTRATION')).rejects.toThrow(NotFoundError);
    await expect(getCustomerChecklist(t.db, ops.actor, custId, 'GOLD_LOAN')).rejects.toThrow(NotFoundError);
  });
});

describe('markChecklistItem', () => {
  it('records the status with who and when, an event and an audit row', async () => {
    await markChecklistItem(t.db, ops.actor, { customerId: custId, requestType: 'REGISTRATION', itemCode: 'AADHAAR', status: 'WITH_CUSTOMER', note: 'Will bring Monday' });
    let v = await getCustomerChecklist(t.db, ops.actor, custId, 'REGISTRATION');
    const a = v.items.find((i) => i.code === 'AADHAAR')!;
    expect(a).toMatchObject({ status: 'WITH_CUSTOMER', markedByName: 'Arun Ops', note: 'Will bring Monday' });
    expect(a.markedAt).toBeInstanceOf(Date);
    await markChecklistItem(t.db, ops.actor, { customerId: custId, requestType: 'REGISTRATION', itemCode: 'AADHAAR', status: 'WITH_US' });
    v = await getCustomerChecklist(t.db, ops.actor, custId, 'REGISTRATION');
    expect(v.items.find((i) => i.code === 'AADHAAR')).toMatchObject({ status: 'WITH_US', note: null });
    expect(await t.db.select().from(customerChecklistItems).where(eq(customerChecklistItems.customerId, custId))).toHaveLength(1);
    const kinds = (await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, custId))).map((e) => e.kind);
    expect(kinds.filter((k) => k === 'CHECKLIST_MARKED')).toHaveLength(2);
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.action, 'checklist.marked'));
    expect(audits.at(-1)!.before).toMatchObject({ status: 'WITH_CUSTOMER' });
    expect(audits.at(-1)!.after).toMatchObject({ status: 'WITH_US', itemCode: 'AADHAAR' });
  });

  it('refuses unknown items, other branches and people without documents.upload', async () => {
    await expect(markChecklistItem(t.db, ops.actor, { customerId: custId, requestType: 'REGISTRATION', itemCode: 'NOPE', status: 'WITH_US' })).rejects.toThrow(ValidationError);
    await expect(markChecklistItem(t.db, ops.actor, { customerId: custId, requestType: 'REGISTRATION', itemCode: 'PAN', status: 'LOST' as never })).rejects.toThrow(ValidationError);
    await expect(markChecklistItem(t.db, ops.actor, { customerId: b2CustId, requestType: 'REGISTRATION', itemCode: 'PAN', status: 'WITH_US' })).rejects.toThrow(NotFoundError);
    await expect(markChecklistItem(t.db, collector.actor, { customerId: custId, requestType: 'REGISTRATION', itemCode: 'PAN', status: 'WITH_US' })).rejects.toThrow(ForbiddenError);
  });

  it('shows when a current document satisfies an item, and follows template changes', async () => {
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: custId, type: 'PHOTO', file: { bytes: SAMPLE.jpeg(), mime: 'image/jpeg' } });
    const v = await getCustomerChecklist(t.db, ops.actor, custId, 'REGISTRATION');
    expect(v.items.find((i) => i.code === 'PHOTO')).toMatchObject({ hasDocument: true, status: 'WITH_US' });
    expect(missingChecklistLabels(v)).toEqual([]);
    await updateSetting(t.db, md.actor, 'documents.checklists', [
      { requestType: 'REGISTRATION', label: 'Registration', items: [{ code: 'PHOTO', label: 'Photo', documentType: 'PHOTO', required: true }] },
      { requestType: 'GOLD_LOAN', label: 'Gold loan', items: [{ code: 'PLEDGE_FORM', label: 'Signed pledge form', documentType: null, required: true }] },
    ]);
    const gold = await getCustomerChecklist(t.db, ops.actor, custId, 'GOLD_LOAN');
    expect(gold.items).toEqual([expect.objectContaining({ code: 'PLEDGE_FORM', hasDocument: false, status: 'NOT_MARKED' })]);
  });
});

describe('getDocumentContact', () => {
  it('gives the WhatsApp number and language for the request link, within scope', async () => {
    expect(await getDocumentContact(t.db, ops.actor, custId)).toEqual({
      customerId: custId, cid: 'CID7001', fullName: 'Kumar', preferredLanguage: 'en', whatsappPhone: '9123456780', aadhaarQrStatus: 'NOT_SCANNED',
    });
    await expect(getDocumentContact(t.db, ops.actor, b2CustId)).rejects.toThrow(NotFoundError);
  });
});

describe('recordDocumentsRequested', () => {
  it('records that the missing items were requested (timeline + audit), within scope', async () => {
    await recordDocumentsRequested(t.db, ops.actor, { customerId: custId, requestType: 'REGISTRATION', items: ['PAN card', 'Photo'], channel: 'WHATSAPP' });
    const ev = (await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, custId))).filter((e) => e.kind === 'DOCUMENTS_REQUESTED');
    expect(ev.map((e) => e.summary)).toEqual([{ requestType: 'REGISTRATION', items: ['PAN card', 'Photo'], channel: 'WHATSAPP' }]);
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.action, 'documents.requested'));
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0]!.after)).not.toContain('9123456780');
    await expect(recordDocumentsRequested(t.db, ops.actor, { customerId: b2CustId, requestType: 'REGISTRATION', items: ['PAN card'], channel: 'WHATSAPP' }))
      .rejects.toThrow(NotFoundError);
    await expect(recordDocumentsRequested(t.db, collector.actor, { customerId: custId, requestType: 'REGISTRATION', items: ['PAN card'], channel: 'WHATSAPP' }))
      .rejects.toThrow(ForbiddenError);
    await expect(recordDocumentsRequested(t.db, ops.actor, { customerId: custId, requestType: 'REGISTRATION', items: [], channel: 'WHATSAPP' }))
      .rejects.toThrow(ValidationError);
  });
});

describe('missingItemsWhatsAppLink', () => {
  it('builds a wa.me link with the request in the customer language', () => {
    const en = missingItemsWhatsAppLink('98765 43210', ['PAN card', 'Photo'], 'en');
    expect(en.startsWith('https://wa.me/919876543210?text=')).toBe(true);
    const text = decodeURIComponent(en.split('?text=')[1]!);
    expect(text).toContain('PAN card, Photo');
    expect(text).toMatch(/^Dear customer/);
    const ta = decodeURIComponent(missingItemsWhatsAppLink('+91 98765 43210', ['PAN card'], 'ta').split('?text=')[1]!);
    expect(ta).toMatch(/வணக்கம்/);
    expect(ta).toContain('PAN card');
  });
  it('whatsAppLink takes the text as given (from messages)', () => {
    expect(whatsAppLink('9876543210', 'வணக்கம் PAN')).toBe(`https://wa.me/919876543210?text=${encodeURIComponent('வணக்கம் PAN')}`);
    expect(() => whatsAppLink('9876543210', '  ')).toThrow(ValidationError);
  });
  it('refuses a number that is not an Indian mobile and an empty list', () => {
    expect(() => missingItemsWhatsAppLink('12345', ['PAN card'], 'en')).toThrow(ValidationError);
    expect(() => missingItemsWhatsAppLink('9876543210', [], 'en')).toThrow(ValidationError);
  });
});
