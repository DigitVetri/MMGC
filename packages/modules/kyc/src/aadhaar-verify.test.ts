// Stage 2 final review I7 + I9: verify an existing customer's Aadhaar with a signed Secure QR (name + DOB + last 4 must
// match what is on file), clear AADHAAR_UNVERIFIED, and keep the UIDAI-signed photo as the customer's photo.
import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { actionItems, and, auditLog, customerEvents, customers, documents, eq, isNull } from '@mmgc/db';
import { ForbiddenError, ValidationError } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { storeKycSecret } from '@mmgc/customers';
import { verifyCustomerAadhaarQr } from './aadhaar-verify';
import { memoryS3 } from './testing/memory-s3';
import { TEST_QR_SIGNER_CERT_PATH, buildSecureQr } from './testing/secure-qr';

let t: TestDb;
let ops: TestStaff;
let collector: TestStaff;
const mem = memoryS3();
let n = 0;
async function imported(over: Partial<typeof customers.$inferInsert> = {}) {
  n += 1;
  const [c] = await t.db.insert(customers).values({
    cid: `CID${9500 + n}`, branchId: ops.actor.branchId, fullName: 'Test Synthetic Person', nameNormalised: 'test synthetic person',
    dob: '1985-08-15', aadhaarLast4: '1234', riskFlags: ['IMPORTED_UNCHECKED', 'AADHAAR_UNVERIFIED'], aadhaarQrStatus: 'NOT_SCANNED', ...over,
  }).returning();
  return c!;
}
const row = async (id: string) => (await t.db.select().from(customers).where(eq(customers.id, id)))[0]!;
const mismatchItems = (id: string) => t.db.select().from(actionItems)
  .where(and(eq(actionItems.kind, 'customers.aadhaarQrMismatch'), eq(actionItems.entityId, id), isNull(actionItems.doneAt)));

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  collector = await makeStaff(t.db, { roles: ['COLLECTION'] });
});
beforeEach(() => { vi.stubEnv('AADHAAR_QR_CERT_PEM_PATH', TEST_QR_SIGNER_CERT_PATH); });
afterAll(async () => { vi.unstubAllEnvs(); await t.drop(); });

describe('verify an existing customer with the Aadhaar QR (I7)', () => {
  it('a matching signed QR verifies the Aadhaar, clears AADHAAR_UNVERIFIED (not IMPORTED_UNCHECKED), and keeps the photo (I9)', async () => {
    const c = await imported();
    const { qrText } = await buildSecureQr();
    const r = await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, c.id, qrText);
    expect(r).toEqual({ status: 'VERIFIED', photoStored: true });
    const after = await row(c.id);
    expect(after).toMatchObject({ aadhaarQrStatus: 'VERIFIED', aadhaarName: 'Test Synthetic Person', riskFlags: ['IMPORTED_UNCHECKED'] });
    expect(after.aadhaarQrScannedAt).not.toBeNull();
    expect(after.version).toBe(c.version + 1);
    const [photo] = await t.db.select().from(documents).where(and(eq(documents.customerId, c.id), eq(documents.type, 'PHOTO')));
    expect(photo).toMatchObject({ source: 'QR', mime: 'image/jpeg' });
    expect(photo!.s3Key.startsWith(`vault/customers/${c.id}/`)).toBe(true);
    const events = (await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, c.id))).map((e) => [e.kind, e.summary]);
    expect(events).toContainEqual(['RISK_FLAGS_CHANGED', { removed: ['AADHAAR_UNVERIFIED'], reason: 'Aadhaar QR verified' }]);
    expect(events).toContainEqual(['EDITED', expect.objectContaining({ qrStatus: 'VERIFIED' })]);
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'customer.aadhaarQrVerified'), eq(auditLog.entityId, c.id)));
    expect(audit!.after).toMatchObject({ cid: c.cid, qrStatus: 'VERIFIED', photoStored: true });
    // Already verified: nothing more to do.
    await expect(verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, c.id, qrText)).rejects.toThrow(ValidationError);
  });

  it('a different name stays unverified with the reason, and Compliance gets an item; a later match closes it', async () => {
    const c = await imported({ fullName: 'Ravi Shankar', nameNormalised: 'ravi shankar' });
    const r = await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, c.id, (await buildSecureQr()).qrText);
    expect(r).toEqual({ status: 'MISMATCH', mismatches: ['NAME'] });
    expect(await row(c.id)).toMatchObject({ aadhaarQrStatus: 'UNVERIFIED', riskFlags: ['IMPORTED_UNCHECKED', 'AADHAAR_UNVERIFIED'] });
    expect(await mismatchItems(c.id)).toEqual([expect.objectContaining({ assigneeRole: 'COMPLIANCE', branchId: c.branchId, href: `/customers/${c.cid}` })]);
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'customer.aadhaarQrMismatch'), eq(auditLog.entityId, c.id)));
    expect(audit!.after).toMatchObject({ mismatches: ['NAME'] });
    expect(await t.db.select().from(documents).where(eq(documents.customerId, c.id))).toEqual([]);
    const fixed = await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, c.id, (await buildSecureQr({ fields: { name: 'Ravi Shankar' } })).qrText);
    expect(fixed.status).toBe('VERIFIED');
    expect(await mismatchItems(c.id)).toEqual([]);
  });

  it('the last 4 digits are checked against the vault (then the record), and filled when nothing is on file', async () => {
    const c = await imported({ aadhaarLast4: null });
    await storeKycSecret(t.db, ops.actor, { customerId: c.id, kind: 'AADHAAR', value: '234123412346' });
    expect(await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, c.id, (await buildSecureQr()).qrText)).toEqual({ status: 'MISMATCH', mismatches: ['LAST4'] });
    const other = await imported({ aadhaarLast4: '9999' });
    expect((await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, other.id, (await buildSecureQr()).qrText)).status).toBe('MISMATCH');
    const blank = await imported({ aadhaarLast4: null });
    expect((await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, blank.id, (await buildSecureQr()).qrText)).status).toBe('VERIFIED');
    expect((await row(blank.id)).aadhaarLast4).toBe('1234');
  });

  it('date of birth: the registration rule (a year-only QR needs a date in that year on file); a full date fills an empty one', async () => {
    const sameYear = await imported({ dob: '1985-01-01' });
    expect((await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, sameYear.id, (await buildSecureQr({ fields: { dob: '1985' } })).qrText)).status).toBe('VERIFIED');
    const otherYear = await imported({ dob: '1986-01-01' });
    expect(await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, otherYear.id, (await buildSecureQr({ fields: { dob: '1985' } })).qrText))
      .toEqual({ status: 'MISMATCH', mismatches: ['DOB'] });
    const none = await imported({ dob: null });
    expect((await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, none.id, (await buildSecureQr({ fields: { dob: '1985' } })).qrText)).status).toBe('MISMATCH');
    const fill = await imported({ dob: null });
    expect((await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, fill.id, (await buildSecureQr()).qrText)).status).toBe('VERIFIED');
    expect((await row(fill.id)).dob).toBe('1985-08-15');
    const wrong = await imported({ dob: '1985-08-16' });
    expect((await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, wrong.id, (await buildSecureQr()).qrText)).status).toBe('MISMATCH');
  });

  it('only a signed QR counts: a wrong signer is refused (Compliance item); no certificate installed says so; unreadable text too', async () => {
    const c = await imported();
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const forged = await buildSecureQr({ privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
    expect(await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, c.id, forged.qrText)).toEqual({ status: 'NOT_VERIFIED', reason: 'BAD_SIGNATURE' });
    expect(await mismatchItems(c.id)).toHaveLength(1);
    expect((await row(c.id)).aadhaarQrStatus).toBe('NOT_SCANNED');
    const d = await imported();
    vi.stubEnv('AADHAAR_QR_CERT_PEM_PATH', '');
    expect(await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, d.id, (await buildSecureQr()).qrText)).toEqual({ status: 'NOT_VERIFIED', reason: 'NO_CERTIFICATE' });
    expect(await mismatchItems(d.id)).toHaveLength(0);
    expect(await verifyCustomerAadhaarQr(t.db, mem.s3, ops.actor, d.id, 'not a qr')).toEqual({ status: 'UNREADABLE', reason: expect.any(String) });
  });

  it('needs customers.edit for the customer\'s branch', async () => {
    const c = await imported();
    await expect(verifyCustomerAadhaarQr(t.db, mem.s3, collector.actor, c.id, (await buildSecureQr()).qrText)).rejects.toThrow(ForbiddenError);
  });
});
