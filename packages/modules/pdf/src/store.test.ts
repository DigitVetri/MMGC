import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, appraisals, auditLog, concerns, customerEvents, customers, documents, eq, generatedDocuments, isUniqueViolation, loans } from '@mmgc/db';
import { createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { ValidationError, filesBucket, getObjectBytes, s3FromEnv } from '@mmgc/platform';
import { makeStaff, seedBranch } from '@mmgc/platform/testing';
import { currentTemplate } from './templates';
import { generatedDocumentS3Key, renderDataSha256, storeGeneratedPdf } from './store';

let t: TestDb;
let ops: Awaited<ReturnType<typeof makeStaff>>;
let customerId: string;
let loanId: string;
let appraisalId: string;
const PDF = new Uint8Array(Buffer.from('%PDF-1.7\n% test document\n%%EOF\n', 'latin1'));
const hash = renderDataSha256({ test: 1 });

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops One' });
  const branch = await seedBranch(t.db);
  const [concern] = await t.db.insert(concerns).values({ code: 'GRC', name: 'GRC' }).returning();
  customerId = (await t.db.insert(customers).values({ cid: 'CID0001', branchId: branch.id, fullName: 'Kumar', nameNormalised: 'kumar' }).returning())[0]!.id;
  const scheme = await insertTestScheme(t.db, concern!.id);
  loanId = (await t.db.insert(loans).values({
    customerId, concernId: concern!.id, type: 'GOLD', subHead: 'GRC GL/0001', principalPaise: 1_500_000n, source: 'NATIVE', ...scheme, createdBy: ops.id,
  }).returning())[0]!.id;
  appraisalId = (await t.db.insert(appraisals).values({ customerId, branchId: branch.id }).returning())[0]!.id;
});
afterAll(async () => { await t.drop(); });

describe('storeGeneratedPdf', () => {
  it('stores the file in the vault, links it to the loan and the customer documents, event + audit', async () => {
    const tpl = await currentTemplate(t.db, 'LOAN_AGREEMENT', 'en');
    const { documentId } = await storeGeneratedPdf(t.db, ops.actor, {
      customerId, loanId, kind: 'LOAN_AGREEMENT', bytes: PDF, templateVersionId: tpl!.id, isDraft: true, dataSha256: hash,
    });
    const [doc] = await t.db.select().from(documents).where(eq(documents.id, documentId));
    expect(doc).toMatchObject({
      customerId, loanId, type: 'LOAN_AGREEMENT', category: 'LOAN_AGREEMENT', mime: 'application/pdf', sizeBytes: PDF.length,
      s3Key: generatedDocumentS3Key(customerId, documentId), sha256: createHash('sha256').update(PDF).digest('hex'),
      originalName: 'loan-agreement-GRC-GL-0001.pdf', uploadedBy: ops.id,
    });
    expect(doc!.s3Key.startsWith('vault/')).toBe(true);
    const [link] = await t.db.select().from(generatedDocuments).where(eq(generatedDocuments.documentId, documentId));
    expect(link).toMatchObject({ kind: 'LOAN_AGREEMENT', templateVersionId: tpl!.id, isDraft: true, dataSha256: hash, generatedBy: ops.id });
    const bytes = await getObjectBytes(s3FromEnv(), filesBucket(), doc!.s3Key);
    expect(Buffer.from(bytes).equals(Buffer.from(PDF))).toBe(true);
    const ev = await t.db.select().from(customerEvents).where(and(eq(customerEvents.customerId, customerId), eq(customerEvents.kind, 'LOAN_DOCUMENT_GENERATED')));
    expect(ev).toHaveLength(1);
    expect(ev[0]!.summary).toMatchObject({ kind: 'LOAN_AGREEMENT', loanSubHead: 'GRC GL/0001' });
    const [a] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.generated'), eq(auditLog.entityId, documentId)));
    expect(a!.actorStaffId).toBe(ops.id);
  });

  it('a system call (no actor) files the document under the staff member who booked the loan', async () => {
    const { documentId } = await storeGeneratedPdf(t.db, null, {
      customerId, loanId, kind: 'APPRAISAL_SLIP', bytes: PDF, isDraft: false, appraisalId, dataSha256: hash,
    });
    const [doc] = await t.db.select().from(documents).where(eq(documents.id, documentId));
    expect(doc).toMatchObject({ uploadedBy: ops.id, category: 'GOLD', type: 'APPRAISAL_SLIP' });
    const [link] = await t.db.select().from(generatedDocuments).where(eq(generatedDocuments.documentId, documentId));
    expect(link!.generatedBy).toBeNull();
  });

  it('rows go in the caller’s transaction: a rollback leaves no document', async () => {
    const [l] = await t.db.select().from(loans).where(eq(loans.id, loanId));
    const loan2 = (await t.db.insert(loans).values({ ...l!, id: undefined, subHead: 'GRC GL/0002' }).returning())[0]!.id;
    const before = (await t.db.select().from(documents)).length;
    await expect(t.db.transaction(async (tx) => {
      await storeGeneratedPdf(tx, ops.actor, { customerId, loanId: loan2, kind: 'APPRAISAL_SLIP', bytes: PDF, isDraft: false, appraisalId, dataSha256: hash });
      throw new Error('caller failed');
    })).rejects.toThrow('caller failed');
    expect(await t.db.select().from(documents)).toHaveLength(before);
  });

  it('security m5: a second current document of the same kind for the same loan is refused by the database', async () => {
    await expect(storeGeneratedPdf(t.db, ops.actor, { customerId, loanId, kind: 'APPRAISAL_SLIP', bytes: PDF, isDraft: false, appraisalId, dataSha256: hash }))
      .rejects.toSatisfy(isUniqueViolation);
  });

  it('refuses what the link rules would refuse, before writing anything', async () => {
    const base = { customerId, loanId, bytes: PDF, isDraft: false, dataSha256: hash };
    await expect(storeGeneratedPdf(t.db, ops.actor, { ...base, kind: 'LOAN_AGREEMENT' })).rejects.toThrow(ValidationError);
    await expect(storeGeneratedPdf(t.db, ops.actor, { ...base, kind: 'APPRAISAL_SLIP' })).rejects.toThrow(ValidationError);
    await expect(storeGeneratedPdf(t.db, ops.actor, { ...base, kind: 'PAYOUT_RECEIPT' })).rejects.toThrow(ValidationError);
    await expect(storeGeneratedPdf(t.db, ops.actor, { ...base, kind: 'APPRAISAL_SLIP', appraisalId, bytes: new Uint8Array([1, 2]) })).rejects.toThrow(/not a PDF/);
    await expect(storeGeneratedPdf(t.db, ops.actor, { ...base, kind: 'APPRAISAL_SLIP', appraisalId, dataSha256: 'x' })).rejects.toThrow(ValidationError);
    const other = (await t.db.insert(customers).values({ cid: 'CID0002', branchId: (await seedBranch(t.db)).id, fullName: 'Ravi', nameNormalised: 'ravi' }).returning())[0]!.id;
    await expect(storeGeneratedPdf(t.db, ops.actor, { ...base, customerId: other, kind: 'APPRAISAL_SLIP', appraisalId })).rejects.toThrow(/not found for this customer/);
  });
});
