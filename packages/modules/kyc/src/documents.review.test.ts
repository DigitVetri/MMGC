// T3 review fixes (I-2, I-4, I-5, M-6, M-8, M-9, M-12, M-14, M-15, appraiser vault rule).
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { actionItems, and, auditLog, customerChecklistItems, customerEvents, customers, documents, eq } from '@mmgc/db';
import { FakeAiProvider } from '@mmgc/ai';
import { ValidationError, updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { markChecklistItem } from './checklist';
import {
  checkDocumentMismatches, confirmDocumentFields, getDocumentFile, listCustomerDocuments, raiseDocumentExpiryAlerts, readDocumentWithAi,
  streamAuditPack, uploadCustomerDocument,
} from './documents';
import { memoryS3, SAMPLE } from './testing/memory-s3';

let t: TestDb;
let ops: TestStaff;
let compliance: TestStaff;
let appraiser: TestStaff;
const { s3 } = memoryS3();
let n = 0;
async function newCustomer(over: Partial<typeof customers.$inferInsert> = {}) {
  n += 1;
  const [c] = await t.db.insert(customers).values({
    cid: `CID${8000 + n}`, branchId: ops.actor.branchId, fullName: 'Kumar Selvam', nameNormalised: 'kumar selvam', dob: '1980-05-01', ...over,
  }).returning();
  return c!;
}
const jpeg = () => ({ bytes: SAMPLE.jpeg(String(Math.random())), mime: 'image/jpeg', name: 'x.jpg' });
const flags = async (id: string) => (await t.db.select({ f: customers.riskFlags }).from(customers).where(eq(customers.id, id)))[0]!.f;
const events = async (id: string, kind: string) =>
  (await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, id))).filter((e) => e.kind === kind);

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
  appraiser = await makeStaff(t.db, { roles: ['APPRAISER'] });
});
afterAll(async () => { await t.drop(); });

describe('Aadhaar print goes to AI only when the QR path failed (I-2)', () => {
  const ai = () => new FakeAiProvider({ documents: { AADHAAR_CARD: { name: { value: 'KUMAR', confidence: 0.9 } } } });
  it('refuses a QR-verified customer and needs the explicit "QR could not be read" flag', async () => {
    const verified = await newCustomer({ aadhaarQrStatus: 'VERIFIED' });
    const d1 = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: verified.id, type: 'AADHAAR', file: jpeg() });
    await expect(readDocumentWithAi(t.db, s3, ai(), ops.actor, d1.documentId, { qrUnreadable: true })).rejects.toThrow(/already read from its QR/);
    const plain = await newCustomer();
    const d2 = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: plain.id, type: 'AADHAAR', file: jpeg() });
    await expect(readDocumentWithAi(t.db, s3, ai(), ops.actor, d2.documentId)).rejects.toThrow(/Scan the QR code first/);
    const r = await readDocumentWithAi(t.db, s3, ai(), ops.actor, d2.documentId, { qrUnreadable: true });
    expect(r.fields.name).toEqual({ value: 'KUMAR', confidence: 0.9 });
  });
});

describe('risk flags (I-5)', () => {
  it('NAME_MISMATCH is set and cleared with one RISK_FLAGS_CHANGED event per real change, without a version bump', async () => {
    const c = await newCustomer();
    const pan = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg(), extracted: { name: 'Rajesh Kannan' } });
    expect(await flags(c.id)).toEqual(['NAME_MISMATCH']);
    await checkDocumentMismatches(t.db, c.id);
    expect(await events(c.id, 'RISK_FLAGS_CHANGED')).toHaveLength(1);
    await confirmDocumentFields(t.db, ops.actor, pan.documentId, { name: 'Kumar Selvam' });
    expect(await flags(c.id)).toEqual([]);
    const ev = await events(c.id, 'RISK_FLAGS_CHANGED');
    expect(ev.map((e) => e.summary)).toEqual([{ added: ['NAME_MISMATCH'] }, { removed: ['NAME_MISMATCH'] }]);
    const [row] = await t.db.select({ v: customers.version }).from(customers).where(eq(customers.id, c.id));
    expect(row!.v).toBe(c.version);
  });

  it('a date-of-birth-only mismatch does not set NAME_MISMATCH', async () => {
    const c = await newCustomer();
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg(), extracted: { name: 'Kumar Selvam', dob: '1990-01-01' } });
    expect((await checkDocumentMismatches(t.db, c.id)).mismatches).toEqual(['DOB:PAN']);
    expect(await flags(c.id)).toEqual([]);
  });

  it('the worker flags DOCUMENT_EXPIRED for a current expired document; a new version clears it', async () => {
    const c = await newCustomer();
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSPORT', file: jpeg(), expiryDate: '2026-11-01' });
    await raiseDocumentExpiryAlerts(t.db, '2026-11-28');
    expect(await flags(c.id)).toEqual(['DOCUMENT_EXPIRED']);
    await raiseDocumentExpiryAlerts(t.db, '2026-11-29');
    expect(await events(c.id, 'RISK_FLAGS_CHANGED')).toHaveLength(1);
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSPORT', file: jpeg(), expiryDate: '2036-11-01' });
    expect(await flags(c.id)).toEqual([]);
  });
});

describe('vehicle insurance reminder lead time (final review P-I9)', () => {
  it('the job reminds a VEHICLE_INSURANCE document vehicles.insuranceReminderDays ahead; other documents stay at 30 days', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], name: 'MD Settings' });
    const c = await newCustomer();
    const today = '2026-12-01';
    const ins = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'VEHICLE_INSURANCE', file: jpeg(), expiryDate: '2027-01-10' }); // 40 days
    const pass = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSPORT', file: jpeg(), expiryDate: '2027-01-10' });
    const item = async (id: string) => (await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `documents.expiry:${id}`))).length;
    await raiseDocumentExpiryAlerts(t.db, today);
    expect([await item(ins.documentId), await item(pass.documentId)]).toEqual([0, 0]); // the 30-day placeholder
    await updateSetting(t.db, md.actor, 'vehicles.insuranceReminderDays', 45);
    await raiseDocumentExpiryAlerts(t.db, today);
    expect([await item(ins.documentId), await item(pass.documentId)]).toEqual([1, 0]);
  });
});

describe('file type from the bytes (M-6)', () => {
  it('stores the sniffed type, not the one the browser claimed', async () => {
    const c = await newCustomer();
    const r = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', file: { bytes: SAMPLE.jpeg(), mime: 'image/png', name: 'p.png' } });
    const [row] = await t.db.select().from(documents).where(eq(documents.id, r.documentId));
    expect(row!.mime).toBe('image/jpeg');
    expect(row!.s3Key.endsWith('.jpg')).toBe(true);
    await expect(uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', file: { bytes: new TextEncoder().encode('GIF89a...'), mime: 'image/gif' } }))
      .rejects.toThrow(ValidationError);
  });
});

describe('view audit (M-8)', () => {
  it('audits identity and financial views, once per staff and document per 10 minutes', async () => {
    const c = await newCustomer();
    // The face photo (identity category): every other identity image is Compliance-only (C1 + m4, own tests).
    const pb = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', file: jpeg() });
    await getDocumentFile(t.db, s3, ops.actor, pb.documentId);
    await getDocumentFile(t.db, s3, ops.actor, pb.documentId);
    await getDocumentFile(t.db, s3, compliance.actor, pb.documentId);
    const views = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.viewed'), eq(auditLog.entityId, pb.documentId)));
    expect(views.map((v) => v.actorStaffId).sort()).toEqual([ops.id, compliance.id].sort());
  });
});

describe('name match (M-9)', () => {
  it('compares with the full name and the Aadhaar name only, not the nickname', async () => {
    const c = await newCustomer({ fullName: 'Kumar Selvam', nickname: 'Rajesh Kannan' });
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg(), extracted: { name: 'Rajesh Kannan' } });
    expect((await checkDocumentMismatches(t.db, c.id)).mismatches).toEqual(['NAME:PAN']);
  });
});

describe('uploads respect manual checklist marks (M-12)', () => {
  it('does not override "with customer" and leaves an existing "with us" mark alone', async () => {
    const c = await newCustomer();
    await markChecklistItem(t.db, ops.actor, { customerId: c.id, requestType: 'REGISTRATION', itemCode: 'PAN', status: 'WITH_CUSTOMER', note: 'Original with customer' });
    await markChecklistItem(t.db, compliance.actor, { customerId: c.id, requestType: 'REGISTRATION', itemCode: 'PHOTO', status: 'WITH_US' });
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', file: jpeg() });
    const items = await t.db.select().from(customerChecklistItems).where(eq(customerChecklistItems.customerId, c.id));
    expect(items.find((i) => i.itemCode === 'PAN')).toMatchObject({ status: 'WITH_CUSTOMER', note: 'Original with customer' });
    expect(items.find((i) => i.itemCode === 'PHOTO')).toMatchObject({ status: 'WITH_US', markedBy: compliance.id });
    expect(await events(c.id, 'CHECKLIST_UPDATED')).toHaveLength(0);
  });
});

describe('uploader id on rows (M-15) and ID numbers need customers.edit', () => {
  it('lists who uploaded; an appraiser may confirm names but not full ID numbers', async () => {
    const c = await newCustomer();
    const r = await uploadCustomerDocument(t.db, s3, appraiser.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    expect((await listCustomerDocuments(t.db, appraiser.actor, c.id))[0]!.uploadedById).toBe(appraiser.id);
    await expect(confirmDocumentFields(t.db, appraiser.actor, r.documentId, { name: 'Kumar Selvam', pan: 'ABCPE1234F' }))
      .rejects.toThrow(ValidationError);
    await confirmDocumentFields(t.db, appraiser.actor, r.documentId, { name: 'Kumar Selvam', pan: null });
  });
});

describe('streamAuditPack (I-4)', () => {
  it('audits first, then streams a zip whose index comes last', async () => {
    const c = await newCustomer();
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', file: jpeg() });
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', file: jpeg() });
    const pack = await streamAuditPack(t.db, s3, compliance.actor, c.id);
    const audits = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.auditPack'), eq(auditLog.entityId, c.id)));
    expect(audits).toHaveLength(1);
    const chunks: Uint8Array[] = [];
    for await (const ch of pack.stream as unknown as AsyncIterable<Uint8Array>) chunks.push(ch);
    const files = unzipSync(Buffer.concat(chunks));
    expect(Object.keys(files)).toEqual(['001-PHOTO-v1-superseded.jpg', '002-PHOTO-v2.jpg', 'index.csv']);
    expect(strFromU8(files['index.csv']!)).toMatch(/,OK\r\n.*,OK\r\n$/s);
  });
});
