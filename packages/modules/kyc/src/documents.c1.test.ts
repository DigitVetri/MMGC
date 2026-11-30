// Stage 2 final review C1: images that show a full Aadhaar, PAN or account number are Compliance-only (reason, audited,
// counted), and the AI reader needs the same permission as storing those numbers (rate-limited, audited by field name).
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { aiCalls, and, auditLog, customers, eq, inArray, kycSecrets } from '@mmgc/db';
import { FakeAiProvider } from '@mmgc/ai';
import { CUSTOMER_UPLOAD_DOCUMENT_TYPES, RESTRICTED_DOCUMENT_TYPES } from '@mmgc/domain';
import { ConflictError, ForbiddenError, TwoPersonViolation, ValidationError, updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { revealKycSecret, storeKycSecret } from '@mmgc/customers';
import {
  VERIFY_REVEAL_REASON, buildAuditPack, confirmDocumentFields, getDocumentFile, readDocumentWithAi, revealDocument, uploadCustomerDocument, verifyDocument,
} from './documents';
import { memoryS3, SAMPLE } from './testing/memory-s3';

let t: TestDb;
let ops: TestStaff;
let compliance: TestStaff;
let md: TestStaff;
let appraiser: TestStaff;
const { s3 } = memoryS3();
let n = 0;
async function newCustomer(over: Partial<typeof customers.$inferInsert> = {}) {
  n += 1;
  const [c] = await t.db.insert(customers).values({
    cid: `CID${9100 + n}`, branchId: ops.actor.branchId, fullName: 'Kumar Selvam', nameNormalised: 'kumar selvam', dob: '1980-05-01', ...over,
  }).returning();
  return c!;
}
const jpeg = () => ({ bytes: SAMPLE.jpeg(String(Math.random())), mime: 'image/jpeg', name: 'x.jpg' });
const REASON = 'Bank asked for the KYC copy';
const AADHAAR_NO = '234123412346';

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  appraiser = await makeStaff(t.db, { roles: ['APPRAISER'] });
});
afterAll(async () => { await t.drop(); });

describe('restricted document images (C1)', () => {
  it('no one but Compliance can open an identity document, passbook, cheque or OTHER image (C1 + m4); a face photo stays open to customer readers', async () => {
    const c = await newCustomer();
    // PAYMENT_PROOF (3a) is restricted too, but filed by the payout (not uploadable here): covered by the domain test.
    for (const type of RESTRICTED_DOCUMENT_TYPES.filter((x) => (CUSTOMER_UPLOAD_DOCUMENT_TYPES as readonly string[]).includes(x))) {
      const d = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type, file: jpeg() });
      for (const who of [ops, md, appraiser]) {
        await expect(getDocumentFile(t.db, s3, who.actor, d.documentId)).rejects.toThrow(/Only Compliance can open it/);
      }
      await expect(revealDocument(t.db, ops.actor, d.documentId, { reason: REASON })).rejects.toThrow(ForbiddenError);
    }
    const photo = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', file: jpeg() });
    await expect(getDocumentFile(t.db, s3, appraiser.actor, photo.documentId)).resolves.toMatchObject({ mime: 'image/jpeg' });
    await expect(revealDocument(t.db, compliance.actor, photo.documentId, { reason: REASON })).rejects.toThrow(ValidationError);
  });

  it('Compliance opens one with a typed reason; the reveal is audited (reason scrubbed) and unlocks only that officer and document', async () => {
    const c = await newCustomer();
    const d = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'AADHAAR', file: jpeg() });
    const other = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    await expect(getDocumentFile(t.db, s3, compliance.actor, d.documentId)).rejects.toThrow(/Give a reason/);
    await expect(revealDocument(t.db, compliance.actor, d.documentId, { reason: 'abc' })).rejects.toThrow(ValidationError);
    const r = await revealDocument(t.db, compliance.actor, d.documentId, { reason: `${REASON} for ${AADHAAR_NO}` });
    expect(r.until.getTime()).toBeGreaterThan(Date.now());
    await expect(getDocumentFile(t.db, s3, compliance.actor, d.documentId)).resolves.toMatchObject({ mime: 'image/jpeg' });
    await expect(getDocumentFile(t.db, s3, compliance.actor, other.documentId)).rejects.toThrow(/Give a reason/);
    const second = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
    await expect(getDocumentFile(t.db, s3, second.actor, d.documentId)).rejects.toThrow(/Give a reason/);
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.revealed'), eq(auditLog.entityId, d.documentId)));
    expect(audit).toMatchObject({ actorStaffId: compliance.id, entityType: 'document' });
    expect(audit!.reason).toContain(REASON);
    expect(audit!.reason).not.toContain(AADHAAR_NO);
    expect(audit!.after).toMatchObject({ customerId: c.id, cid: c.cid, type: 'AADHAAR', version: 1 });
  });

  it('document reveals and number reveals share one daily limit (an MD setting)', async () => {
    const officer = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
    await updateSetting(t.db, md.actor, 'customers.limits', { revealsPerDay: 3, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 });
    try {
      const c = await newCustomer();
      const s = await storeKycSecret(t.db, ops.actor, { customerId: c.id, kind: 'AADHAAR', value: AADHAAR_NO });
      const [secret] = await t.db.select().from(kycSecrets).where(eq(kycSecrets.id, s.id));
      await revealKycSecret(t.db, officer.actor, { customerId: c.id, secretId: secret!.id, reason: REASON });
      await revealKycSecret(t.db, officer.actor, { customerId: c.id, secretId: secret!.id, reason: REASON });
      const d = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSBOOK', file: jpeg() });
      await revealDocument(t.db, officer.actor, d.documentId, { reason: REASON });
      await expect(revealDocument(t.db, officer.actor, d.documentId, { reason: REASON })).rejects.toThrow(/limit of 3 reveals/);
      await expect(revealKycSecret(t.db, officer.actor, { customerId: c.id, secretId: secret!.id, reason: REASON })).rejects.toThrow(ConflictError);
    } finally {
      await updateSetting(t.db, md.actor, 'customers.limits', { revealsPerDay: 20, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 });
    }
  });

  it('D1: opening a pending document to verify it does not count toward the daily limit; it is audited with purpose VERIFY', async () => {
    const officer = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
    await updateSetting(t.db, md.actor, 'customers.limits', { revealsPerDay: 1, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 });
    try {
      const c = await newCustomer();
      const pending = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
      const other = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSBOOK', file: jpeg() });
      // The first verify-opening of each pending document is not counted: the one counted reveal of the day is still free.
      for (const doc of [pending, other]) await revealDocument(t.db, officer.actor, doc.documentId, { purpose: 'VERIFY' });
      await expect(getDocumentFile(t.db, s3, officer.actor, pending.documentId)).resolves.toMatchObject({ mime: 'image/jpeg' });
      const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.revealed'), eq(auditLog.entityId, pending.documentId), eq(auditLog.actorStaffId, officer.id)));
      expect(audit!.reason).toBe(VERIFY_REVEAL_REASON);
      expect(audit!.after).toMatchObject({ purpose: 'VERIFY', type: 'PAN' });
      await revealDocument(t.db, officer.actor, other.documentId, { reason: REASON });
      // Every other opening counts: the limit of 1 is now used.
      await expect(revealDocument(t.db, officer.actor, other.documentId, { reason: REASON })).rejects.toThrow(/limit of 1 reveals/);
      // A document that is no longer pending is never opened "to verify": its view counts.
      await verifyDocument(t.db, officer.actor, pending.documentId, { decision: 'VERIFIED' });
      await expect(revealDocument(t.db, officer.actor, pending.documentId, { purpose: 'VERIFY' })).rejects.toThrow(/not waiting for verification/);
      await expect(revealDocument(t.db, officer.actor, pending.documentId, { reason: REASON })).rejects.toThrow(/limit of 1 reveals/);
    } finally {
      await updateSetting(t.db, md.actor, 'customers.limits', { revealsPerDay: 20, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 });
    }
  });

  it('m-a: only the first verify-opening of a document per officer per day is free; opening it again counts', async () => {
    const officer = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
    await updateSetting(t.db, md.actor, 'customers.limits', { revealsPerDay: 1, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 });
    try {
      const c = await newCustomer();
      const d = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'AADHAAR', file: jpeg() });
      await revealDocument(t.db, officer.actor, d.documentId, { purpose: 'VERIFY' }); // free
      await revealDocument(t.db, officer.actor, d.documentId, { purpose: 'VERIFY' }); // counted: uses the 1 of the day
      await expect(revealDocument(t.db, officer.actor, d.documentId, { purpose: 'VERIFY' })).rejects.toThrow(/limit of 1 reveals/);
      // Another officer's first opening of the same document is still free.
      const second = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
      await revealDocument(t.db, second.actor, d.documentId, { purpose: 'VERIFY' });
      await revealDocument(t.db, second.actor, d.documentId, { reason: REASON });
    } finally {
      await updateSetting(t.db, md.actor, 'customers.limits', { revealsPerDay: 20, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 });
    }
  });

  it('D1: only someone who may verify that document opens it to verify (two-person rule, verify permission)', async () => {
    const c = await newCustomer();
    const own = await uploadCustomerDocument(t.db, s3, compliance.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    await expect(revealDocument(t.db, compliance.actor, own.documentId, { purpose: 'VERIFY' })).rejects.toThrow(TwoPersonViolation);
    await expect(revealDocument(t.db, ops.actor, own.documentId, { purpose: 'VERIFY' })).rejects.toThrow(ForbiddenError);
    const n0 = (await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.revealed'), eq(auditLog.entityId, own.documentId)))).length;
    expect(n0).toBe(0);
  });

  it('the audit pack leaves restricted images out for the MD; Compliance must give a reason, which counts as a reveal', async () => {
    const c = await newCustomer();
    const pan = jpeg();
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: pan });
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', file: jpeg() });
    const mdPack = unzipSync((await buildAuditPack(t.db, s3, md.actor, c.id)).bytes);
    expect(Object.keys(mdPack).filter((f) => f !== 'index.csv')).toEqual([expect.stringContaining('PHOTO')]);
    expect(strFromU8(mdPack['index.csv']!)).toMatch(/,PAN,.*RESTRICTED/);
    await expect(buildAuditPack(t.db, s3, compliance.actor, c.id)).rejects.toThrow(/Say why you need them/);
    const packs = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.auditPack'), eq(auditLog.entityId, c.id)));
    expect(packs).toHaveLength(1); // the refused attempt wrote nothing
    const full = unzipSync((await buildAuditPack(t.db, s3, compliance.actor, c.id, { reason: REASON })).bytes);
    const panFile = Object.keys(full).find((f) => f.includes('PAN'))!;
    expect([...full[panFile]!]).toEqual([...pan.bytes]);
    const reveal = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.revealed'), eq(auditLog.entityId, c.id)));
    expect(reveal).toEqual([expect.objectContaining({ actorStaffId: compliance.id, entityType: 'customer', reason: REASON })]);
    expect(reveal[0]!.after).toMatchObject({ auditPack: true, documents: 1 });
  });
});

describe('AI reader (C1): same permission as storing the numbers, rate-limited, audited by field name', () => {
  const ai = () => new FakeAiProvider({
    db: t.db,
    documents: { PAN_CARD: { name: { value: 'KUMAR SELVAM', confidence: 0.95 }, pan: { value: 'ABCPE1234F', confidence: 0.9 } } },
  });

  it('an Appraiser (documents.upload without customers.create/edit) cannot run it; front desk can', async () => {
    const c = await newCustomer();
    const d = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    await expect(readDocumentWithAi(t.db, s3, ai(), appraiser.actor, d.documentId)).rejects.toThrow(ForbiddenError);
    const r = await readDocumentWithAi(t.db, s3, ai(), ops.actor, d.documentId);
    expect(r.fields.pan?.value).toBe('ABCPE1234F');
  });

  it('each read is audited with the field names it read, never the values', async () => {
    const c = await newCustomer();
    const d = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    await readDocumentWithAi(t.db, s3, ai(), ops.actor, d.documentId);
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.aiRead'), eq(auditLog.entityId, d.documentId)));
    expect(audit).toMatchObject({ actorStaffId: ops.id, entityType: 'document' });
    expect(audit!.after).toMatchObject({ customerId: c.id, type: 'PAN', outcome: 'OK', fieldsRead: ['name', 'pan'] });
    expect(JSON.stringify({ after: audit!.after, before: audit!.before, reason: audit!.reason })).not.toMatch(/ABCPE1234F|KUMAR SELVAM/);
  });

  it('a failed read is audited too, and reads per person per hour are limited by the MD setting', async () => {
    const reader = await makeStaff(t.db, { roles: ['OPERATIONS'] });
    await updateSetting(t.db, md.actor, 'customers.limits', { revealsPerDay: 20, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 2 });
    try {
      const c = await newCustomer();
      const d = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
      await expect(readDocumentWithAi(t.db, s3, new FakeAiProvider({ fail: true }), reader.actor, d.documentId)).rejects.toThrow(/by hand/);
      await readDocumentWithAi(t.db, s3, ai(), reader.actor, d.documentId);
      const before = (await t.db.select().from(aiCalls).where(eq(aiCalls.actorStaffId, reader.id))).length;
      await expect(readDocumentWithAi(t.db, s3, ai(), reader.actor, d.documentId)).rejects.toThrow(/2 times in the last hour/);
      expect((await t.db.select().from(aiCalls).where(eq(aiCalls.actorStaffId, reader.id))).length).toBe(before);
      const reads = await t.db.select().from(auditLog).where(and(eq(auditLog.actorStaffId, reader.id), inArray(auditLog.action, ['document.aiRead'])));
      expect(reads.map((r) => (r.after as { outcome: string }).outcome).sort()).toEqual(['FAILED', 'OK']);
    } finally {
      await updateSetting(t.db, md.actor, 'customers.limits', { revealsPerDay: 20, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 });
    }
  });
});

describe('AI reader is not a way to unmask stored numbers (N2) and returns only what it should (m2)', () => {
  it('a document whose details are already confirmed is refused before the AI is called', async () => {
    const c = await newCustomer();
    const d = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    await confirmDocumentFields(t.db, ops.actor, d.documentId, { name: 'Kumar Selvam', pan: 'BCDPE4321G' });
    const ai = new FakeAiProvider({ db: t.db, documents: { PAN_CARD: { pan: { value: 'BCDPE4321G', confidence: 0.9 } } } });
    const calls = (await t.db.select().from(aiCalls)).length;
    await expect(readDocumentWithAi(t.db, s3, ai, ops.actor, d.documentId)).rejects.toThrow(/already confirmed.*Compliance can reveal/);
    expect((await t.db.select().from(aiCalls)).length).toBe(calls);
  });

  it('a PAN or account number the customer already has on file comes back masked; a new one is shown in full', async () => {
    const c = await newCustomer();
    await storeKycSecret(t.db, ops.actor, { customerId: c.id, kind: 'PAN', value: 'CDEPE5432H' });
    await storeKycSecret(t.db, ops.actor, { customerId: c.id, kind: 'BANK_ACCOUNT', value: '123456789012' });
    const pan = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    const onFile = new FakeAiProvider({ db: t.db, documents: { PAN_CARD: { pan: { value: 'cdepe 5432h', confidence: 0.9 } } } });
    const r = await readDocumentWithAi(t.db, s3, onFile, ops.actor, pan.documentId);
    expect(r.fields.pan).toEqual({ value: 'XXXXXX432H', confidence: 0.9 });
    const fresh = new FakeAiProvider({ db: t.db, documents: { PAN_CARD: { pan: { value: 'DEFPE6543J', confidence: 0.9 } } } });
    expect((await readDocumentWithAi(t.db, s3, fresh, ops.actor, pan.documentId)).fields.pan?.value).toBe('DEFPE6543J');
    const book = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSBOOK', file: jpeg() });
    const acct = new FakeAiProvider({ db: t.db, documents: { PASSBOOK: { accountNumber: { value: '1234 5678 9012', confidence: 0.8 } } } });
    const a = await readDocumentWithAi(t.db, s3, acct, ops.actor, book.documentId);
    expect(a.fields.accountNumber?.value).not.toContain('123456789012');
    expect(a.fields.accountNumber?.value).toMatch(/9012$/);
  });

  it('m-b: numbers wrapped in other text are found before the on-file check; what cannot be parsed is masked', async () => {
    const c = await newCustomer();
    await storeKycSecret(t.db, ops.actor, { customerId: c.id, kind: 'PAN', value: 'EFGPE7654K' });
    await storeKycSecret(t.db, ops.actor, { customerId: c.id, kind: 'BANK_ACCOUNT', value: '123456789012' });
    const panDoc = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    const read = async (docId: string, schema: 'PAN_CARD' | 'PASSBOOK', field: string, value: string) =>
      (await readDocumentWithAi(t.db, s3, new FakeAiProvider({ db: t.db, documents: { [schema]: { [field]: { value, confidence: 0.9 } } } }), ops.actor, docId)).fields[field]?.value;
    expect(await read(panDoc.documentId, 'PAN_CARD', 'pan', 'PAN: EFGPE7654K')).toBe('XXXXXX654K');
    // A new PAN in extra text: the PAN itself, for the person to confirm.
    expect(await read(panDoc.documentId, 'PAN_CARD', 'pan', 'PAN No. FGHPE8765L')).toBe('FGHPE8765L');
    // Nothing parsable: long digit runs masked.
    expect(await read(panDoc.documentId, 'PAN_CARD', 'pan', 'unclear 2341 2341 2346')).not.toMatch(/2341 2341 2346/);
    const book = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSBOOK', file: jpeg() });
    expect(await read(book.documentId, 'PASSBOOK', 'accountNumber', 'A/c No. 1234 5678 9012')).toBe('XXXX9012');
    expect(await read(book.documentId, 'PASSBOOK', 'accountNumber', 'A/c No. 5555-6666-7777')).toBe('555566667777');
    expect(await read(book.documentId, 'PASSBOOK', 'accountNumber', 'see page 2')).toBe('see page 2');
  });

  it('m2: the Aadhaar last 4 is cut to exactly 4 digits and other values have ID numbers scrubbed', async () => {
    const c = await newCustomer();
    const d = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'AADHAAR', file: jpeg() });
    const ai = new FakeAiProvider({ db: t.db, documents: { AADHAAR_CARD: {
      aadhaarLast4: { value: '2341 2341 2346', confidence: 0.9 },
      address: { value: '12 Test Street, Aadhaar 2341 2341 2346, PAN ABCPE1234F', confidence: 0.9 },
      name: { value: 'Kumar Selvam', confidence: 0.9 },
    } } });
    const r = await readDocumentWithAi(t.db, s3, ai, ops.actor, d.documentId, { qrUnreadable: true });
    expect(r.fields.aadhaarLast4?.value).toBe('2346');
    expect(r.fields.address?.value).not.toMatch(/2341 2341 2346|ABCPE1234F/);
    expect(r.fields.name?.value).toBe('Kumar Selvam');
    const junk = new FakeAiProvider({ db: t.db, documents: { AADHAAR_CARD: { aadhaarLast4: { value: '23', confidence: 0.9 } } } });
    expect((await readDocumentWithAi(t.db, s3, junk, ops.actor, d.documentId, { qrUnreadable: true })).fields.aadhaarLast4).toEqual({ value: null, confidence: 0 });
  });
});
