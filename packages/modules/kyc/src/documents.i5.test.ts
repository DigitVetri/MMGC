// Stage 2 final review I5: an expiry alert closes when the document is replaced, never for good by hand: one closed
// while the document is still current and expiring comes back on the next nightly run.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { actionItems, and, customers, eq, isNull, sql } from '@mmgc/db';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { raiseDocumentExpiryAlerts, uploadCustomerDocument } from './documents';
import { memoryS3, SAMPLE } from './testing/memory-s3';

let t: TestDb;
let ops: TestStaff;
const { s3 } = memoryS3();
const openExpiry = (documentId: string) =>
  t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'documents.expiry'), eq(actionItems.entityId, documentId), isNull(actionItems.doneAt)));

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
});
afterAll(async () => { await t.drop(); });

it('a closed expiry alert reappears while the document is still current and expired; a replaced document stays quiet', async () => {
  const [c] = await t.db.insert(customers).values({ cid: 'CID9401', branchId: ops.actor.branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning();
  const file = () => ({ bytes: SAMPLE.jpeg(String(Math.random())), mime: 'image/jpeg', name: 'p.jpg' });
  const d = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c!.id, type: 'PASSPORT', file: file(), expiryDate: '2026-11-20' });
  expect(await raiseDocumentExpiryAlerts(t.db, '2026-11-28')).toBe(1);
  // Closed without the condition clearing (e.g. by hand before I5): the next run raises it again.
  await t.db.update(actionItems).set({ doneAt: sql`now()` }).where(eq(actionItems.entityId, d.documentId));
  expect(await openExpiry(d.documentId)).toHaveLength(0);
  expect(await raiseDocumentExpiryAlerts(t.db, '2026-11-29')).toBe(1);
  expect(await openExpiry(d.documentId)).toHaveLength(1);
  // An open alert is not raised twice.
  expect(await raiseDocumentExpiryAlerts(t.db, '2026-11-30')).toBe(0);
  // A new version replaces the document: the alert closes and does not come back.
  await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c!.id, type: 'PASSPORT', file: file(), expiryDate: '2036-11-20' });
  expect(await openExpiry(d.documentId)).toHaveLength(0);
  expect(await raiseDocumentExpiryAlerts(t.db, '2026-12-01')).toBe(0);
});

it('decision 30 Nov: the uploader may verify their own document only when the MD allows it; each self-verify is audited', async () => {
  const { TwoPersonViolation, updateSetting } = await import('@mmgc/platform');
  const { auditLog } = await import('@mmgc/db');
  const { verifyDocument } = await import('./documents');
  const officer = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
  const md = await makeStaff(t.db, { roles: ['MD'] });
  const [c] = await t.db.insert(customers).values({ cid: 'CID9402', branchId: ops.actor.branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning();
  const up = () => uploadCustomerDocument(t.db, s3, officer.actor, { customerId: c!.id, type: 'VOTER_ID', file: { bytes: SAMPLE.jpeg(String(Math.random())), mime: 'image/jpeg', name: 'v.jpg' } });
  // Not set: the two-person rule holds.
  const d1 = await up();
  await expect(verifyDocument(t.db, officer.actor, d1.documentId, { decision: 'VERIFIED' })).rejects.toThrow(TwoPersonViolation);
  await updateSetting(t.db, md.actor, 'documents.uploaderMayVerify', false);
  await expect(verifyDocument(t.db, officer.actor, d1.documentId, { decision: 'VERIFIED' })).rejects.toThrow(TwoPersonViolation);
  // Allowed: the uploader verifies, and the audit row says so.
  await updateSetting(t.db, md.actor, 'documents.uploaderMayVerify', true);
  await verifyDocument(t.db, officer.actor, d1.documentId, { decision: 'VERIFIED' });
  const [self] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.verified'), eq(auditLog.entityId, d1.documentId)));
  expect(self!.after).toMatchObject({ status: 'VERIFIED', selfVerified: true });
  // Someone else's verification is not marked as a self-verify.
  const d2 = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c!.id, type: 'PASSPORT', file: { bytes: SAMPLE.jpeg(String(Math.random())), mime: 'image/jpeg', name: 'p.jpg' } });
  await verifyDocument(t.db, officer.actor, d2.documentId, { decision: 'VERIFIED' });
  const [other] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'document.verified'), eq(auditLog.entityId, d2.documentId)));
  expect(other!.after).toMatchObject({ selfVerified: false });
});

it('minor 2: a rejection reason or a file name never keeps an Aadhaar or PAN number', async () => {
  const { documents } = await import('@mmgc/db');
  const { verifyDocument } = await import('./documents');
  const officer = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
  const [c] = await t.db.insert(customers).values({ cid: 'CID9403', branchId: ops.actor.branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning();
  const d = await uploadCustomerDocument(t.db, s3, ops.actor, {
    customerId: c!.id, type: 'VOTER_ID', file: { bytes: SAMPLE.jpeg(String(Math.random())), mime: 'image/jpeg', name: 'e-aadhaar 234123412346 ABCPE1234F.jpg' },
  });
  await verifyDocument(t.db, officer.actor, d.documentId, { decision: 'REJECTED', reason: 'Shows Aadhaar 2341 2341 2346 instead' });
  const [row] = await t.db.select().from(documents).where(eq(documents.id, d.documentId));
  expect(row!.originalName).toBe('e-aadhaar *** ***.jpg');
  expect(row!.rejectionReason).toBe('Shows Aadhaar *** instead');
});
