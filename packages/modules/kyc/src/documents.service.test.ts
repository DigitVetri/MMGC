import { createHash } from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import {
  actionItems, aiCalls, and, auditLog, branches, customerChecklistItems, customerEvents, customers, documents, eq, isNull, kycSecrets,
} from '@mmgc/db';
import { FakeAiProvider } from '@mmgc/ai';
import { DOCUMENT_TYPE_CATEGORY } from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, TwoPersonViolation, ValidationError, decryptSecret, filesBucket, putObject, rolesWith,
} from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { vaultAad } from '@mmgc/customers';
import {
  buildAuditPack, checkDocumentMismatches, confirmDocumentFields, getDocumentFile, listCustomerDocuments, listCustomerLoanDocuments, listDocumentMismatches, raiseDocumentExpiryAlerts,
  readDocumentWithAi, uploadCustomerDocument, verifyDocument,
} from './documents';
import { memoryS3, SAMPLE } from './testing/memory-s3';

let t: TestDb;
let ops: TestStaff;
let compliance: TestStaff;
let md: TestStaff;
let collector: TestStaff;
let b2Id: string;
const mem = memoryS3();
const s3 = mem.s3;

let seq = 0;
async function newCustomer(over: Partial<typeof customers.$inferInsert> = {}) {
  seq += 1;
  const [c] = await t.db.insert(customers).values({
    cid: `CID${String(5000 + seq)}`, branchId: ops.actor.branchId, fullName: 'Kumar Selvam', nameNormalised: 'kumar selvam',
    dob: '1980-05-01', ...over,
  }).returning();
  return c!;
}
const jpeg = (name = 'a.jpg', extra = String(Math.random())) => ({ bytes: SAMPLE.jpeg(extra), mime: 'image/jpeg', name });

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Arun Ops' });
  compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'], name: 'Kavya Compliance' });
  md = await makeStaff(t.db, { roles: ['MD'] });
  collector = await makeStaff(t.db, { roles: ['COLLECTION'] });
  const [b2] = await t.db.insert(branches).values({ code: 'B2', name: 'Tiruppur' }).returning();
  b2Id = b2!.id;
});
afterAll(async () => { await t.drop(); });

describe('uploadCustomerDocument', () => {
  it('stores the file under vault/, records sha256, version 1, the timeline event and the audit row', async () => {
    const c = await newCustomer();
    const file = jpeg('pan front.jpg');
    const r = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file, expiryDate: null });
    expect(r.version).toBe(1);
    const [row] = await t.db.select().from(documents).where(eq(documents.id, r.documentId));
    expect(row!.s3Key).toBe(`vault/customers/${c.id}/${r.documentId}.jpg`);
    expect(row!.sha256).toBe(createHash('sha256').update(file.bytes).digest('hex'));
    expect(row!.category).toBe('IDENTITY');
    expect(row!.originalName).toBe('pan front.jpg');
    expect(row!.uploadedBy).toBe(ops.id);
    expect(mem.objects.get(`${filesBucket()}/${row!.s3Key}`)?.contentType).toBe('image/jpeg');
    const events = await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, c.id));
    expect(events.map((e) => e.kind)).toContain('DOCUMENT_UPLOADED');
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.uploaded'), eq(auditLog.entityId, r.documentId)));
    expect(audit!.after).toMatchObject({ type: 'PAN', version: 1, customerId: c.id });
  });

  it('a new upload of the same type supersedes the old one and keeps history', async () => {
    const c = await newCustomer();
    const first = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'AADHAAR', file: jpeg() });
    const second = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'AADHAAR', file: jpeg() });
    expect(second.version).toBe(2);
    const [old] = await t.db.select().from(documents).where(eq(documents.id, first.documentId));
    expect(old!.supersededAt).not.toBeNull();
    const [cur] = await t.db.select().from(documents).where(eq(documents.id, second.documentId));
    expect(cur!.supersedesId).toBe(first.documentId);
    expect((await listCustomerDocuments(t.db, ops.actor, c.id)).map((d) => d.id)).toEqual([second.documentId]);
    const all = await listCustomerDocuments(t.db, ops.actor, c.id, { includeSuperseded: true });
    expect(all.map((d) => d.version)).toEqual([2, 1]);
    expect(all[1]!.supersededAt).toBeInstanceOf(Date);
    expect(all[0]!.uploadedByName).toBe('Arun Ops');
    const superseded = (await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, c.id))).filter((e) => e.kind === 'DOCUMENT_SUPERSEDED');
    expect(superseded).toEqual([expect.objectContaining({ entityId: first.documentId, summary: { type: 'AADHAAR', version: 1, supersededBy: second.documentId } })]);
  });

  it('two uploads of the same type at once leave exactly one current version', async () => {
    const c = await newCustomer();
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() })),
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(ConflictError);
    const current = (await listCustomerDocuments(t.db, ops.actor, c.id)).filter((d) => d.type === 'PAN');
    expect(current).toHaveLength(1);
    expect(current[0]!.version).toBe(1 + ok.length);
  });

  it('OTHER documents never supersede each other', async () => {
    const c = await newCustomer();
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'OTHER', file: jpeg() });
    const b = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'OTHER', file: jpeg() });
    expect(b.version).toBe(1);
    expect(await listCustomerDocuments(t.db, ops.actor, c.id)).toHaveLength(2);
  });

  it('accepts only real images and PDFs up to 10 MB', async () => {
    const c = await newCustomer();
    const up = (file: { bytes: Uint8Array; mime: string; name?: string }) =>
      uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', file });
    await expect(up({ bytes: new TextEncoder().encode('<html>'), mime: 'text/html' })).rejects.toThrow(ValidationError);
    await expect(up({ bytes: new TextEncoder().encode('<html>'), mime: 'image/jpeg' })).rejects.toThrow(/does not look like/);
    await expect(up({ bytes: new Uint8Array(0), mime: 'image/jpeg' })).rejects.toThrow(ValidationError);
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set([0xff, 0xd8, 0xff]);
    await expect(up({ bytes: big, mime: 'image/jpeg' })).rejects.toThrow(/10 MB/);
    await expect(up({ bytes: SAMPLE.png(), mime: 'image/png' })).resolves.toMatchObject({ version: 1 });
    await expect(uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSBOOK', file: { bytes: SAMPLE.pdf(), mime: 'application/pdf' } }))
      .resolves.toMatchObject({ version: 1 });
    await expect(uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'CHEQUE', file: { bytes: SAMPLE.webp(), mime: 'image/webp' } }))
      .resolves.toMatchObject({ version: 1 });
    await expect(uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'VOTER_ID', file: jpeg(), expiryDate: '2026-02-30' }))
      .rejects.toThrow(ValidationError);
  });

  it('is branch-scoped and needs documents.upload', async () => {
    const other = await newCustomer({ branchId: b2Id });
    await expect(uploadCustomerDocument(t.db, s3, ops.actor, { customerId: other.id, type: 'PAN', file: jpeg() })).rejects.toThrow(NotFoundError);
    await expect(uploadCustomerDocument(t.db, s3, collector.actor, { customerId: other.id, type: 'PAN', file: jpeg() })).rejects.toThrow(ForbiddenError);
    await expect(uploadCustomerDocument(t.db, s3, compliance.actor, { customerId: other.id, type: 'PAN', file: jpeg() })).resolves.toBeTruthy();
  });

  it('never stores a full Aadhaar, PAN or account number in extracted', async () => {
    const c = await newCustomer();
    const r = await uploadCustomerDocument(t.db, s3, ops.actor, {
      customerId: c.id, type: 'AADHAAR', file: jpeg(), source: 'MANUAL',
      extracted: { name: 'Kumar Selvam', aadhaarLast4: '2341 2341 2346', note: 'PAN ABCPE1234F acct 123456789012' },
    });
    const [row] = await t.db.select().from(documents).where(eq(documents.id, r.documentId));
    const json = JSON.stringify(row!.extracted);
    expect(json).not.toMatch(/234123412346|2341 2341 2346|ABCPE1234F|123456789012/);
    expect(row!.extracted).toMatchObject({ name: 'Kumar Selvam', aadhaarLast4: '2346' });
    // Typed by a person at upload = confirmed by them.
    expect(row!.fieldsConfirmedBy).toBe(ops.id);
  });

  it('marks the matching checklist item as with us', async () => {
    const c = await newCustomer();
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', file: jpeg() });
    const items = await t.db.select().from(customerChecklistItems).where(eq(customerChecklistItems.customerId, c.id));
    expect(items).toEqual([expect.objectContaining({ requestType: 'REGISTRATION', itemCode: 'PHOTO', status: 'WITH_US', markedBy: ops.id })]);
    // A cancelled cheque satisfies the passbook item.
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'CHEQUE', file: jpeg() });
    const after = await t.db.select().from(customerChecklistItems).where(eq(customerChecklistItems.customerId, c.id));
    expect(after.find((i) => i.itemCode === 'PASSBOOK')?.status).toBe('WITH_US');
    const updates = (await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, c.id))).filter((e) => e.kind === 'CHECKLIST_UPDATED');
    expect(updates.map((e) => e.summary)).toEqual([
      { requestType: 'REGISTRATION', itemCode: 'PHOTO', status: 'WITH_US', byUpload: true },
      { requestType: 'REGISTRATION', itemCode: 'PASSBOOK', status: 'WITH_US', byUpload: true },
    ]);
  });
});

describe('getDocumentFile', () => {
  it('returns the bytes within scope and audits views of identity documents', async () => {
    const c = await newCustomer();
    const file = jpeg('face.jpg');
    const r = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', file });
    const got = await getDocumentFile(t.db, s3, ops.actor, r.documentId);
    expect([...got.bytes]).toEqual([...file.bytes]);
    expect(got.mime).toBe('image/jpeg');
    expect(got.name).toBe('face.jpg');
    const views = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.viewed'), eq(auditLog.entityId, r.documentId)));
    expect(views).toHaveLength(1);
    const b2Ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
    const otherBranch = { ...b2Ops.actor, branchId: b2Id };
    await expect(getDocumentFile(t.db, s3, otherBranch, r.documentId)).rejects.toThrow(NotFoundError);
    await expect(getDocumentFile(t.db, s3, ops.actor, '00000000-0000-4000-8000-000000000000')).rejects.toThrow(NotFoundError);
  });

  it('Stage 3a (I-2): the loan PDFs open here for anyone with loans.view, audited once per staff member and document per 10 minutes', async () => {
    // The loan page links its PDFs to this route (customers.view): every loans.view role must hold customers.view.
    expect(rolesWith('loans.view').filter((r) => !rolesWith('customers.view').includes(r))).toEqual([]);
    const c = await newCustomer();
    const viewsOf = async (id: string) =>
      t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.viewed'), eq(auditLog.entityId, id)));
    for (const type of ['LOAN_AGREEMENT', 'APPRAISAL_SLIP', 'PAYOUT_RECEIPT'] as const) {
      const s3Key = `vault/customers/${c.id}/generated/${type}.pdf`;
      await putObject(s3, filesBucket(), s3Key, SAMPLE.pdf(), 'application/pdf');
      const [d] = await t.db.insert(documents).values({
        customerId: c.id, type, category: DOCUMENT_TYPE_CATEGORY[type], s3Key, sha256: 'e'.repeat(64), mime: 'application/pdf', sizeBytes: 16, uploadedBy: md.id,
      }).returning();
      expect((await getDocumentFile(t.db, s3, ops.actor, d!.id)).mime).toBe('application/pdf');
      await getDocumentFile(t.db, s3, ops.actor, d!.id);
      await getDocumentFile(t.db, s3, collector.actor, d!.id);
      const views = await viewsOf(d!.id);
      expect(views.map((v) => v.actorStaffId).sort()).toEqual([ops.id, collector.id].sort());
      expect(views[0]!.after).toMatchObject({ customerId: c.id, type });
    }
    // A customer upload filed under a category that is not audited (a face photo filed as GOLD) is still not audited.
    const photo = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', category: 'GOLD', file: jpeg() });
    await getDocumentFile(t.db, s3, ops.actor, photo.documentId);
    expect(await viewsOf(photo.documentId)).toEqual([]);
  });
});

describe('AI document reader', () => {
  it('returns suggestions with confidence, records only confidence and source, and logs the call', async () => {
    const c = await newCustomer();
    const r = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    const ai = new FakeAiProvider({
      db: t.db,
      documents: { PAN_CARD: { name: { value: 'KUMAR SELVAM', confidence: 0.95 }, pan: { value: 'ABCPE1234F', confidence: 0.62 } } },
    });
    const out = await readDocumentWithAi(t.db, s3, ai, ops.actor, r.documentId);
    expect(out.fields.pan).toEqual({ value: 'ABCPE1234F', confidence: 0.62 });
    expect(out.fields.dob).toEqual({ value: null, confidence: 0 });
    const [row] = await t.db.select().from(documents).where(eq(documents.id, r.documentId));
    expect(row!.extracted).toBeNull();
    expect(row!.source).toBe('AI');
    expect(row!.confidence).toMatchObject({ pan: 0.62, name: 0.95 });
    const calls = await t.db.select().from(aiCalls).where(eq(aiCalls.entityId, r.documentId));
    expect(calls).toEqual([expect.objectContaining({ purpose: 'DOCUMENT_EXTRACT', outcome: 'OK', actorStaffId: ops.id })]);
  });

  it('refuses types it cannot read and turns an AI failure into a manual-entry message', async () => {
    const c = await newCustomer();
    const photo = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', file: jpeg() });
    await expect(readDocumentWithAi(t.db, s3, new FakeAiProvider(), ops.actor, photo.documentId)).rejects.toThrow(ValidationError);
    const pan = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    await expect(readDocumentWithAi(t.db, s3, new FakeAiProvider({ fail: true }), ops.actor, pan.documentId)).rejects.toThrow(/by hand/);
    await expect(readDocumentWithAi(t.db, s3, new FakeAiProvider(), collector.actor, pan.documentId)).rejects.toThrow(ForbiddenError);
  });
});

describe('confirmDocumentFields', () => {
  it('sends the full PAN to the vault and keeps only the masked value on the document', async () => {
    const c = await newCustomer();
    const r = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg(), source: 'AI' });
    await confirmDocumentFields(t.db, ops.actor, r.documentId, { name: 'Kumar Selvam', fatherName: '', dob: '1980-05-01', pan: 'abcpe1234f' });
    const [row] = await t.db.select().from(documents).where(eq(documents.id, r.documentId));
    expect(row!.extracted).toEqual({ name: 'Kumar Selvam', fatherName: null, dob: '1980-05-01', pan: 'XXXXXX234F' });
    expect(row!.fieldsConfirmedBy).toBe(ops.id);
    expect(row!.fieldsConfirmedAt).toBeInstanceOf(Date);
    expect(row!.source).toBe('AI');
    const [secret] = await t.db.select().from(kycSecrets).where(and(eq(kycSecrets.customerId, c.id), eq(kycSecrets.kind, 'PAN'), isNull(kycSecrets.supersededAt)));
    expect(decryptSecret(secret!.ciphertext, vaultAad(c.id, 'PAN'))).toBe('ABCPE1234F');
    const kinds = (await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, c.id))).map((e) => e.kind);
    expect(kinds).toContain('KYC_STORED');
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.entityId, r.documentId));
    expect(JSON.stringify(audits.map((a) => [a.before, a.after]))).not.toContain('ABCPE1234F');
    // Confirming again with the masked value shown does not store a second vault entry.
    await confirmDocumentFields(t.db, ops.actor, r.documentId, { name: 'Kumar Selvam', fatherName: 'Selvam', dob: '1980-05-01', pan: 'XXXXXX234F' });
    expect(await t.db.select().from(kycSecrets).where(and(eq(kycSecrets.customerId, c.id), eq(kycSecrets.kind, 'PAN')))).toHaveLength(1);
  });

  it('stores a passbook account with its IFSC and validates every field', async () => {
    const c = await newCustomer();
    const r = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSBOOK', file: jpeg() });
    await expect(confirmDocumentFields(t.db, ops.actor, r.documentId, { ifsc: 'BAD' })).rejects.toThrow(ValidationError);
    await expect(confirmDocumentFields(t.db, ops.actor, r.documentId, { favouriteColour: 'blue' })).rejects.toThrow(ValidationError);
    await expect(confirmDocumentFields(t.db, ops.actor, r.documentId, { accountNumber: '12' })).rejects.toThrow(ValidationError);
    await confirmDocumentFields(t.db, ops.actor, r.documentId, {
      accountHolderName: 'Kumar Selvam', bankName: 'State Bank', branchName: 'RS Puram', ifsc: 'sbin0001234', accountNumber: '1234 5678 9012',
    });
    const [row] = await t.db.select().from(documents).where(eq(documents.id, r.documentId));
    expect(row!.extracted).toMatchObject({ ifsc: 'SBIN0001234', accountNumber: 'XXXX9012' });
    const [acct] = await t.db.select().from(kycSecrets).where(and(eq(kycSecrets.customerId, c.id), eq(kycSecrets.kind, 'BANK_ACCOUNT')));
    expect(acct).toMatchObject({ ifsc: 'SBIN0001234', bankName: 'State Bank', last4: '9012' });
  });

  it('refuses a superseded version', async () => {
    const c = await newCustomer();
    const a = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    await expect(confirmDocumentFields(t.db, ops.actor, a.documentId, { name: 'X' })).rejects.toThrow(/newer version/);
  });
});

describe('verifyDocument', () => {
  it('E (integration): a generated loan document or a payout proof is not a KYC document — it is never verified', async () => {
    const c = await newCustomer();
    const [d] = await t.db.insert(documents).values({
      customerId: c.id, type: 'LOAN_AGREEMENT', category: 'LOAN_AGREEMENT', s3Key: `vault/customers/${c.id}/generated/x.pdf`, sha256: 'e'.repeat(64),
      mime: 'application/pdf', sizeBytes: 10, uploadedBy: ops.id,
    }).returning();
    await expect(verifyDocument(t.db, compliance.actor, d!.id, { decision: 'VERIFIED' })).rejects.toThrow(/not checked here/);
    // Nor can anyone upload one on the Documents tab (the system files them).
    for (const type of ['LOAN_AGREEMENT', 'APPRAISAL_SLIP', 'PAYOUT_RECEIPT', 'PAYMENT_PROOF']) {
      await expect(uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type, file: jpeg() } as never)).rejects.toThrow(ValidationError);
    }
    // Generated loan PDFs show on the Documents tab in their own list; a payout proof stays in the documents on file
    // (restricted, revealed by Compliance).
    expect((await listCustomerDocuments(t.db, ops.actor, c.id)).some((x) => x.id === d!.id)).toBe(false);
    expect(await listCustomerLoanDocuments(t.db, ops.actor, c.id)).toEqual([expect.objectContaining({ id: d!.id, type: 'LOAN_AGREEMENT', loanId: null })]);
  });
  it('Compliance verifies or rejects with a reason; the uploader is told about a rejection', async () => {
    const c = await newCustomer();
    const r = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'AADHAAR', file: jpeg() });
    await expect(verifyDocument(t.db, ops.actor, r.documentId, { decision: 'VERIFIED' })).rejects.toThrow(ForbiddenError);
    await expect(verifyDocument(t.db, compliance.actor, r.documentId, { decision: 'REJECTED' })).rejects.toThrow(ValidationError);
    await verifyDocument(t.db, compliance.actor, r.documentId, { decision: 'REJECTED', reason: 'Photo is blurred' });
    let [row] = await t.db.select().from(documents).where(eq(documents.id, r.documentId));
    expect(row).toMatchObject({ verificationStatus: 'REJECTED', rejectionReason: 'Photo is blurred', verifiedBy: compliance.id });
    const open = await t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `documents.rejected:${r.documentId}`), isNull(actionItems.doneAt)));
    expect(open).toEqual([expect.objectContaining({ kind: 'documents.rejected', assigneeStaffId: ops.id })]);
    await verifyDocument(t.db, compliance.actor, r.documentId, { decision: 'VERIFIED' });
    [row] = await t.db.select().from(documents).where(eq(documents.id, r.documentId));
    expect(row).toMatchObject({ verificationStatus: 'VERIFIED', rejectionReason: null });
    expect(await t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `documents.rejected:${r.documentId}`), isNull(actionItems.doneAt)))).toHaveLength(0);
    const kinds = (await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, c.id))).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['DOCUMENT_REJECTED', 'DOCUMENT_VERIFIED']));
    const audits = (await t.db.select().from(auditLog).where(eq(auditLog.entityId, r.documentId))).map((a) => a.action);
    expect(audits).toEqual(expect.arrayContaining(['document.rejected', 'document.verified']));
  });

  it('the person who uploaded a document cannot verify it', async () => {
    const c = await newCustomer();
    const r = await uploadCustomerDocument(t.db, s3, compliance.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    await expect(verifyDocument(t.db, compliance.actor, r.documentId, { decision: 'VERIFIED' })).rejects.toThrow(TwoPersonViolation);
  });
});

describe('checkDocumentMismatches', () => {
  it('queues a mismatch to Compliance once per customer and closes it when resolved', async () => {
    const c = await newCustomer({ fullName: 'Kumar Selvam', nameNormalised: 'kumar selvam', dob: '1980-05-01' });
    const pan = await uploadCustomerDocument(t.db, s3, ops.actor, {
      customerId: c.id, type: 'PAN', file: jpeg(), extracted: { name: 'Rajesh Kannan', dob: '1980-05-01' },
    });
    const r1 = await checkDocumentMismatches(t.db, c.id);
    expect(r1.mismatches).toEqual(['NAME:PAN']);
    await uploadCustomerDocument(t.db, s3, ops.actor, {
      customerId: c.id, type: 'AADHAAR', file: jpeg(), extracted: { name: 'Kumar Selvam', dob: '1981-01-01' },
    });
    const r2 = await checkDocumentMismatches(t.db, c.id);
    expect(r2.mismatches.sort()).toEqual(['DOB:AADHAAR', 'NAME:PAN']);
    expect(await listDocumentMismatches(t.db, ops.actor, c.cid)).toEqual(['DOB:AADHAAR', 'NAME:PAN']);
    const items = await t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `documents.mismatch:${c.id}`), isNull(actionItems.doneAt)));
    expect(items).toEqual([expect.objectContaining({ kind: 'documents.mismatch', assigneeRole: 'COMPLIANCE', entityId: c.id })]);
    expect(items[0]!.href).toBe(`/customers/${c.cid}/documents`);
    expect(JSON.stringify(items[0]!.params)).not.toMatch(/Rajesh|1981/);
    await confirmDocumentFields(t.db, ops.actor, pan.documentId, { name: 'Kumar Selvam', fatherName: null, dob: '1980-05-01', pan: null });
    const aadhaar = (await listCustomerDocuments(t.db, ops.actor, c.id)).find((d) => d.type === 'AADHAAR')!;
    await confirmDocumentFields(t.db, ops.actor, aadhaar.id, { name: 'Kumar Selvam', dob: '1980-05-01' });
    expect((await checkDocumentMismatches(t.db, c.id)).mismatches).toEqual([]);
    expect(await t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `documents.mismatch:${c.id}`), isNull(actionItems.doneAt)))).toHaveLength(0);
  });

  it('accepts small spelling differences and the Aadhaar name', async () => {
    const c = await newCustomer({ fullName: 'K. Selvam', nameNormalised: 'k selvam', aadhaarName: 'Kumar Selvam' });
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg(), extracted: { name: 'KUMAR SELVAM' } });
    expect((await checkDocumentMismatches(t.db, c.id)).mismatches).toEqual([]);
  });
});

describe('raiseDocumentExpiryAlerts', () => {
  beforeEach(async () => {
    await t.db.update(documents).set({ expiryAlertedAt: new Date() }).where(isNull(documents.expiryAlertedAt));
  });
  it('raises one item per document expiring within 30 days, once', async () => {
    const c = await newCustomer();
    const soon = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'DRIVING_LICENCE', file: jpeg(), expiryDate: '2026-12-20' });
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSPORT', file: jpeg(), expiryDate: '2027-02-01' });
    const old = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'VOTER_ID', file: jpeg(), expiryDate: '2026-12-01' });
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'VOTER_ID', file: jpeg(), expiryDate: '2031-12-01' });
    expect(await raiseDocumentExpiryAlerts(t.db, '2026-11-28')).toBe(1);
    expect(await raiseDocumentExpiryAlerts(t.db, '2026-11-29')).toBe(0);
    const items = await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `documents.expiry:${soon.documentId}`));
    expect(items).toEqual([expect.objectContaining({
      kind: 'documents.expiry', assigneeRole: 'OPERATIONS', branchId: ops.actor.branchId, href: `/customers/${c.cid}/documents`,
    })]);
    expect(items[0]!.params).toMatchObject({ cid: c.cid, type: 'DRIVING_LICENCE', expiryDate: '20-12-2026' });
    expect(await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `documents.expiry:${old.documentId}`))).toHaveLength(0);
  });
  it('closes the alert when the document is replaced', async () => {
    const c = await newCustomer();
    const a = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSPORT', file: jpeg(), expiryDate: '2026-12-10' });
    expect(await raiseDocumentExpiryAlerts(t.db, '2026-11-28')).toBe(1);
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSPORT', file: jpeg(), expiryDate: '2036-12-10' });
    expect(await t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `documents.expiry:${a.documentId}`), isNull(actionItems.doneAt)))).toHaveLength(0);
  });
});

describe('buildAuditPack', () => {
  it('zips every version with an index CSV, for Compliance and MD only, audited', async () => {
    const c = await newCustomer();
    const v1 = jpeg('aadhaar-old.jpg', 'one');
    const v2 = jpeg('=cmd|evil.jpg', 'two');
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'AADHAAR', file: v1 });
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'AADHAAR', file: v2 });
    await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSBOOK', file: { bytes: SAMPLE.pdf(), mime: 'application/pdf' } });
    await expect(buildAuditPack(t.db, s3, ops.actor, c.id)).rejects.toThrow(ForbiddenError);
    const pack = await buildAuditPack(t.db, s3, compliance.actor, c.id, { reason: 'Regulator inspection' });
    expect(pack.filename).toMatch(new RegExp(`^audit-pack-${c.cid}-\\d{8}\\.zip$`));
    const files = unzipSync(pack.bytes);
    const names = Object.keys(files).sort();
    expect(names).toHaveLength(4);
    expect(names).toContain('index.csv');
    const csv = strFromU8(files['index.csv']!);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toMatch(/^file,type,category,version,current,/);
    expect(lines).toHaveLength(4);
    expect(csv).toContain("'=cmd|evil.jpg"); // spreadsheet formulas are neutralised
    expect(csv).not.toContain('MISMATCH');
    const aadhaarV1 = names.find((n) => n.includes('AADHAAR-v1'))!;
    expect([...files[aadhaarV1]!]).toEqual([...v1.bytes]);
    const audit = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.auditPack'), eq(auditLog.entityId, c.id)));
    expect(audit[0]!.after).toMatchObject({ files: 3 });
    const kinds = (await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, c.id))).map((e) => e.kind);
    expect(kinds).toContain('AUDIT_PACK_DOWNLOADED');
    // The MD gets the pack without the images that show full numbers (C1).
    const mdFiles = unzipSync((await buildAuditPack(t.db, s3, md.actor, c.id)).bytes);
    expect(Object.keys(mdFiles)).toEqual(['index.csv']);
    expect(strFromU8(mdFiles['index.csv']!).match(/RESTRICTED/g)).toHaveLength(3);
  });

  it('flags a file whose bytes no longer match the stored hash', async () => {
    const c = await newCustomer();
    const r = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PHOTO', file: jpeg() });
    const [row] = await t.db.select().from(documents).where(eq(documents.id, r.documentId));
    mem.objects.set(`${filesBucket()}/${row!.s3Key}`, { body: SAMPLE.jpeg('tampered'), contentType: 'image/jpeg' });
    const pack = await buildAuditPack(t.db, s3, compliance.actor, c.id);
    expect(strFromU8(unzipSync(pack.bytes)['index.csv']!)).toContain('MISMATCH');
  });
});
