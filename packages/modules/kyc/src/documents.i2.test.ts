// Stage 2 final review I2: a PAN or bank account confirmed from a document goes through the same duplicate gate as
// registration and edit (override with a reason, flag, timeline), and the candidates shown count toward the budget (I1).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { and, auditLog, customerEvents, customers, documents, eq, isNull, kycSecrets } from '@mmgc/db';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { DuplicateCustomerError, storeKycSecret } from '@mmgc/customers';
import { confirmDocumentFields, uploadCustomerDocument } from './documents';
import { memoryS3, SAMPLE } from './testing/memory-s3';

let t: TestDb;
let ops: TestStaff;
const { s3 } = memoryS3();
let n = 0;
async function newCustomer() {
  n += 1;
  const [c] = await t.db.insert(customers).values({
    cid: `CID${9300 + n}`, branchId: ops.actor.branchId, fullName: `Kumar Selvam ${n}`, nameNormalised: `kumar selvam ${n}`, dob: '1980-05-01',
  }).returning();
  return c!;
}
const jpeg = () => ({ bytes: SAMPLE.jpeg(String(Math.random())), mime: 'image/jpeg', name: 'x.jpg' });
const vault = (customerId: string) => t.db.select().from(kycSecrets).where(and(eq(kycSecrets.customerId, customerId), isNull(kycSecrets.supersededAt)));

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
});
afterAll(async () => { await t.drop(); });

describe('confirmDocumentFields duplicate gate (I2)', () => {
  it('a PAN already on another customer stops the save, shows the candidate and counts as a duplicate check', async () => {
    const owner = await newCustomer();
    await storeKycSecret(t.db, ops.actor, { customerId: owner.id, kind: 'PAN', value: 'KKKPL1234M' });
    const c = await newCustomer();
    const d = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    const err = await confirmDocumentFields(t.db, ops.actor, d.documentId, { name: c.fullName, pan: 'KKKPL1234M' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DuplicateCustomerError);
    expect((err as DuplicateCustomerError).candidates).toEqual([expect.objectContaining({ customerId: owner.id, reasons: ['SAME_PAN'] })]);
    expect(await vault(c.id)).toHaveLength(0);
    const [doc] = await t.db.select().from(documents).where(eq(documents.id, d.documentId));
    expect(doc!.fieldsConfirmedAt).toBeNull();
    const audits = await t.db.select().from(auditLog).where(and(eq(auditLog.actorStaffId, ops.id), eq(auditLog.action, 'customers.dedupe_lookup')));
    expect(audits.map((a) => a.after)).toContainEqual({ via: 'DOCUMENT_FIELDS', candidates: 1 });
  });

  it('"a different person" with a reason saves it, flags the customer and writes the override on the timeline', async () => {
    const owner = await newCustomer();
    await storeKycSecret(t.db, ops.actor, { customerId: owner.id, kind: 'BANK_ACCOUNT', value: '556677889900', ifsc: 'SBIN0001234' });
    const c = await newCustomer();
    const d = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PASSBOOK', file: jpeg() });
    const fields = { accountHolderName: c.fullName, accountNumber: '556677889900', ifsc: 'SBIN0001234', bankName: 'SBI' };
    await expect(confirmDocumentFields(t.db, ops.actor, d.documentId, fields)).rejects.toThrow(DuplicateCustomerError);
    await confirmDocumentFields(t.db, ops.actor, d.documentId, fields, { duplicateOverride: { reason: 'Joint account with his son', candidateIds: [owner.id] } });
    expect((await vault(c.id)).map((v) => v.kind)).toEqual(['BANK_ACCOUNT']);
    const [row] = await t.db.select().from(customers).where(eq(customers.id, c.id));
    expect(row!.riskFlags).toContain('DUPLICATE_OVERRIDDEN');
    expect(row!.duplicateOverrideReason).toBe('Joint account with his son');
    const events = await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, c.id));
    expect(events.find((e) => e.kind === 'DEDUPE_OVERRIDDEN')!.summary).toMatchObject({ candidateCids: [owner.cid] });
  });

  it('the customer\'s own number confirmed again is not a duplicate', async () => {
    const c = await newCustomer();
    await storeKycSecret(t.db, ops.actor, { customerId: c.id, kind: 'PAN', value: 'MMMPN1234P' });
    const d = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c.id, type: 'PAN', file: jpeg() });
    await confirmDocumentFields(t.db, ops.actor, d.documentId, { name: c.fullName, pan: 'MMMPN1234P' });
    expect(await vault(c.id)).toHaveLength(1);
  });
});
