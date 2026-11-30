// Stage 2 final review I7 + I9: verify an existing customer's Aadhaar with a signed Secure QR (name + DOB + last 4 must
// match what is on file), clear AADHAAR_UNVERIFIED, and keep the UIDAI-signed photo as the customer's photo.
import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { actionItems, and, auditLog, customerEvents, customerPhones, customers, documents, eq, isNull } from '@mmgc/db';
import { ForbiddenError, ValidationError, lookupHash } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { addCustomerPhone, storeKycSecret, updateCustomer, updateCustomerPhone } from '@mmgc/customers';
import { closeAadhaarQrReview, openAadhaarQrReviews, prepareVerifiedQrPhoto, storeQrPhoto, verifyCustomerAadhaarQr } from './aadhaar-verify';
import { memoryS3 } from './testing/memory-s3';
import { TEST_QR_SIGNER_CERT_PATH, buildSecureQr } from './testing/secure-qr';

let t: TestDb;
let ops: TestStaff;
let collector: TestStaff;
let compliance: TestStaff;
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
const openItems = (kind: string, id: string) => t.db.select().from(actionItems)
  .where(and(eq(actionItems.kind, kind), eq(actionItems.entityId, id), isNull(actionItems.doneAt)));
const mismatchItems = (id: string) => openItems('customers.aadhaarQrMismatch', id);
/** A phone that came with the record (registered / imported in the same transaction: same created_at as the customer). */
const addPhone = async (customerId: string, phone: string) => {
  const [c] = await t.db.select({ createdAt: customers.createdAt }).from(customers).where(eq(customers.id, customerId));
  const [p] = await t.db.insert(customerPhones).values({ customerId, phone, phoneHash: lookupHash('PHONE', phone), createdAt: c!.createdAt }).returning();
  return p!;
};
const photos = (id: string) => t.db.select().from(documents).where(and(eq(documents.customerId, id), eq(documents.type, 'PHOTO')));
/** Identity the record must keep when a QR is not accepted. */
const identity = async (id: string) => {
  const r = await row(id);
  return { dob: r.dob, aadhaarLast4: r.aadhaarLast4, aadhaarName: r.aadhaarName, riskFlags: r.riskFlags, version: r.version };
};
/** A QR for a person nobody else in this test database shares (own last 4, DOB and name), so no duplicate is found. */
let u = 0;
function uniquePerson() {
  u += 1;
  const last4 = String(4000 + u);
  const day = String(u).padStart(2, '0'); // a different date of birth per person (u stays under 29 in this file)
  return { fields: { referenceId: `${last4}20261128103000123`, dob: `${day}-03-1971`, name: `Unique Testperson Number ${u}` }, dob: `1971-03-${day}`, last4 };
}

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  collector = await makeStaff(t.db, { roles: ['COLLECTION'] });
  compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
});
beforeEach(() => { vi.stubEnv('AADHAAR_QR_CERT_PEM_PATH', TEST_QR_SIGNER_CERT_PATH); });
afterAll(async () => { vi.unstubAllEnvs(); await t.drop(); });

describe('verify an existing customer with the Aadhaar QR (I7)', () => {
  it('a matching signed QR verifies the Aadhaar and clears AADHAAR_UNVERIFIED (not IMPORTED_UNCHECKED); the service stores no photo (N3)', async () => {
    const c = await imported();
    const { qrText } = await buildSecureQr();
    const r = await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, qrText);
    expect(r).toEqual({ status: 'VERIFIED' });
    const after = await row(c.id);
    expect(after).toMatchObject({ aadhaarQrStatus: 'VERIFIED', aadhaarName: 'Test Synthetic Person', riskFlags: ['IMPORTED_UNCHECKED'] });
    expect(after.aadhaarQrScannedAt).not.toBeNull();
    expect(after.version).toBe(c.version + 1);
    // N3: no S3 / sandbox work inside the transaction — the web action stores the photo after its commit.
    expect(await photos(c.id)).toEqual([]);
    const events = (await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, c.id))).map((e) => [e.kind, e.summary]);
    expect(events).toContainEqual(['RISK_FLAGS_CHANGED', { removed: ['AADHAAR_UNVERIFIED'], reason: 'Aadhaar QR verified' }]);
    expect(events).toContainEqual(['EDITED', expect.objectContaining({ qrStatus: 'VERIFIED' })]);
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'customer.aadhaarQrVerified'), eq(auditLog.entityId, c.id)));
    expect(audit!.after).toMatchObject({ cid: c.cid, qrStatus: 'VERIFIED' });
    // Already verified: nothing more to do.
    await expect(verifyCustomerAadhaarQr(t.db, ops.actor, c.id, qrText)).rejects.toThrow(ValidationError);
  });

  it('a different name stays unverified with the reason, and Compliance gets an item; a later match closes it', async () => {
    const c = await imported({ fullName: 'Ravi Shankar', nameNormalised: 'ravi shankar' });
    const r = await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, (await buildSecureQr()).qrText);
    expect(r).toEqual({ status: 'MISMATCH', mismatches: ['NAME'] });
    expect(await row(c.id)).toMatchObject({ aadhaarQrStatus: 'UNVERIFIED', riskFlags: ['IMPORTED_UNCHECKED', 'AADHAAR_UNVERIFIED'] });
    expect(await mismatchItems(c.id)).toEqual([expect.objectContaining({ assigneeRole: 'COMPLIANCE', branchId: c.branchId, href: `/customers/${c.cid}` })]);
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'customer.aadhaarQrMismatch'), eq(auditLog.entityId, c.id)));
    expect(audit!.after).toMatchObject({ mismatches: ['NAME'] });
    expect(await t.db.select().from(documents).where(eq(documents.customerId, c.id))).toEqual([]);
    const fixed = await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, (await buildSecureQr({ fields: { name: 'Ravi Shankar' } })).qrText);
    expect(fixed.status).toBe('VERIFIED');
    expect(await mismatchItems(c.id)).toEqual([]);
  });

  it('the last 4 digits are checked against the vault (then the record), and filled when nothing is on file', async () => {
    const c = await imported({ aadhaarLast4: null });
    await storeKycSecret(t.db, ops.actor, { customerId: c.id, kind: 'AADHAAR', value: '234123412346' });
    expect(await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, (await buildSecureQr()).qrText)).toEqual({ status: 'MISMATCH', mismatches: ['LAST4'] });
    const other = await imported({ aadhaarLast4: '9999' });
    expect((await verifyCustomerAadhaarQr(t.db, ops.actor, other.id, (await buildSecureQr()).qrText)).status).toBe('MISMATCH');
    const p = uniquePerson();
    const blank = await imported({ aadhaarLast4: null, dob: p.dob, fullName: p.fields.name, nameNormalised: p.fields.name.toLowerCase() });
    expect((await verifyCustomerAadhaarQr(t.db, ops.actor, blank.id, (await buildSecureQr({ fields: p.fields })).qrText)).status).toBe('VERIFIED');
    expect((await row(blank.id)).aadhaarLast4).toBe(p.last4);
  });

  it('date of birth: the registration rule (a year-only QR needs a date in that year on file); a full date fills an empty one', async () => {
    const sameYear = await imported({ dob: '1985-01-01' });
    expect((await verifyCustomerAadhaarQr(t.db, ops.actor, sameYear.id, (await buildSecureQr({ fields: { dob: '1985' } })).qrText)).status).toBe('VERIFIED');
    const otherYear = await imported({ dob: '1986-01-01' });
    expect(await verifyCustomerAadhaarQr(t.db, ops.actor, otherYear.id, (await buildSecureQr({ fields: { dob: '1985' } })).qrText))
      .toEqual({ status: 'MISMATCH', mismatches: ['DOB'] });
    const none = await imported({ dob: null });
    expect((await verifyCustomerAadhaarQr(t.db, ops.actor, none.id, (await buildSecureQr({ fields: { dob: '1985' } })).qrText)).status).toBe('MISMATCH');
    const p = uniquePerson();
    const fill = await imported({ dob: null, aadhaarLast4: p.last4, fullName: p.fields.name, nameNormalised: p.fields.name.toLowerCase() });
    expect((await verifyCustomerAadhaarQr(t.db, ops.actor, fill.id, (await buildSecureQr({ fields: p.fields })).qrText)).status).toBe('VERIFIED');
    expect((await row(fill.id)).dob).toBe(p.dob);
    const wrong = await imported({ dob: '1985-08-16' });
    expect((await verifyCustomerAadhaarQr(t.db, ops.actor, wrong.id, (await buildSecureQr()).qrText)).status).toBe('MISMATCH');
  });

  it('only a signed QR counts: a wrong signer is refused (Compliance item); no certificate installed says so; unreadable text too', async () => {
    const c = await imported();
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const forged = await buildSecureQr({ privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
    expect(await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, forged.qrText)).toEqual({ status: 'NOT_VERIFIED', reason: 'BAD_SIGNATURE' });
    expect(await mismatchItems(c.id)).toHaveLength(1);
    expect((await row(c.id)).aadhaarQrStatus).toBe('NOT_SCANNED');
    const d = await imported();
    vi.stubEnv('AADHAAR_QR_CERT_PEM_PATH', '');
    expect(await verifyCustomerAadhaarQr(t.db, ops.actor, d.id, (await buildSecureQr()).qrText)).toEqual({ status: 'NOT_VERIFIED', reason: 'NO_CERTIFICATE' });
    expect(await mismatchItems(d.id)).toHaveLength(0);
    expect(await verifyCustomerAadhaarQr(t.db, ops.actor, d.id, 'not a qr')).toEqual({ status: 'UNREADABLE', reason: expect.any(String) });
  });

  it('needs customers.edit for the customer\'s branch', async () => {
    const c = await imported();
    await expect(verifyCustomerAadhaarQr(t.db, collector.actor, c.id, (await buildSecureQr()).qrText)).rejects.toThrow(ForbiddenError);
  });
});

describe('N1: a name match alone never verifies, and a QR never takes on someone else\'s identity', () => {
  /** No DOB and no last 4 on file: the name is the only thing the QR can be compared with. */
  const legacy = (p: ReturnType<typeof uniquePerson>) =>
    imported({ dob: null, aadhaarLast4: null, fullName: p.fields.name, nameNormalised: p.fields.name.toLowerCase() });

  it('name only, no saved number matches the QR mobile: pending Compliance, nothing filled, not verified', async () => {
    const p = uniquePerson();
    const c = await legacy(p);
    await addPhone(c.id, '9000000001');
    const before = await identity(c.id);
    const r = await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, (await buildSecureQr({ fields: p.fields, mobile: '9876543210' })).qrText);
    expect(r).toEqual({ status: 'NEEDS_REVIEW', reason: 'NAME_ONLY' });
    expect(await identity(c.id)).toEqual(before);
    expect((await row(c.id)).aadhaarQrStatus).toBe('UNVERIFIED');
    expect(await photos(c.id)).toEqual([]);
    expect(await openItems('customers.aadhaarQrNameOnly', c.id))
      .toEqual([expect.objectContaining({ assigneeRole: 'COMPLIANCE', branchId: c.branchId, href: `/customers/${c.cid}`, params: { cid: c.cid } })]);
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'customer.aadhaarQrNeedsReview'), eq(auditLog.entityId, c.id)));
    expect(audit!.after).toEqual({ cid: c.cid, reason: 'NAME_ONLY' });
    expect(await openAadhaarQrReviews(t.db, c.id)).toEqual(['customers.aadhaarQrNameOnly']);
  });

  it('name only and a QR without a mobile hash, or a customer without numbers: pending too', async () => {
    const p = uniquePerson();
    const c = await legacy(p);
    await addPhone(c.id, '9876543210');
    expect(await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, (await buildSecureQr({ fields: p.fields, mobile: null })).qrText))
      .toEqual({ status: 'NEEDS_REVIEW', reason: 'NAME_ONLY' });
    const q = uniquePerson();
    const d = await legacy(q);
    expect(await verifyCustomerAadhaarQr(t.db, ops.actor, d.id, (await buildSecureQr({ fields: q.fields })).qrText))
      .toEqual({ status: 'NEEDS_REVIEW', reason: 'NAME_ONLY' });
    expect((await row(d.id)).dob).toBeNull();
  });

  it('name plus a saved number that matches the QR mobile hash (UIDAI rule): verified and filled', async () => {
    const p = uniquePerson();
    const c = await legacy(p);
    await addPhone(c.id, '9000000002');
    await addPhone(c.id, '9876543210');
    const r = await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, (await buildSecureQr({ fields: p.fields, mobile: '9876543210' })).qrText);
    expect(r.status).toBe('VERIFIED');
    expect(await row(c.id)).toMatchObject({ aadhaarQrStatus: 'VERIFIED', dob: p.dob, aadhaarLast4: p.last4, aadhaarName: p.fields.name });
    expect(await openAadhaarQrReviews(t.db, c.id)).toEqual([]);
  });

  it('a fill that hits a registered customer (last 4 + DOB) is refused: pending Compliance with the CIDs, nothing filled', async () => {
    const p = uniquePerson();
    const other = await imported({ dob: p.dob, aadhaarLast4: p.last4, fullName: 'Someone Else Entirely', nameNormalised: 'someone else entirely' });
    // DOB on file and equal; last 4 empty → would be filled → the duplicate check runs first.
    const c = await imported({ dob: p.dob, aadhaarLast4: null, fullName: p.fields.name, nameNormalised: p.fields.name.toLowerCase() });
    const before = await identity(c.id);
    const r = await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, (await buildSecureQr({ fields: p.fields })).qrText);
    expect(r).toEqual({ status: 'NEEDS_REVIEW', reason: 'POSSIBLE_DUPLICATE' });
    expect(await identity(c.id)).toEqual(before);
    expect(await photos(c.id)).toEqual([]);
    expect(await openItems('customers.aadhaarQrPossibleDuplicate', c.id))
      .toEqual([expect.objectContaining({ assigneeRole: 'COMPLIANCE', params: { cid: c.cid, candidates: other.cid } })]);
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'customer.aadhaarQrNeedsReview'), eq(auditLog.entityId, c.id)));
    expect(audit!.after).toEqual({ cid: c.cid, reason: 'POSSIBLE_DUPLICATE', candidateCids: [other.cid] });
  });

  it('a different person\'s QR with a similar name never changes the stored identity', async () => {
    const c = await imported();
    await addPhone(c.id, '9876543210');
    const before = await identity(c.id);
    const stranger = await buildSecureQr({ fields: { name: 'Test Synthetic Persons', dob: '01-01-1990', referenceId: '987620261128103000123' }, mobile: '9876543210' });
    expect(await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, stranger.qrText)).toEqual({ status: 'MISMATCH', mismatches: ['DOB', 'LAST4'] });
    expect(await identity(c.id)).toEqual(before);
    expect(await photos(c.id)).toEqual([]);
  });

  it('Compliance confirms a name-only QR with a reason: verified, filled, items closed, the reason audited', async () => {
    const p = uniquePerson();
    const c = await legacy(p);
    const qr = (await buildSecureQr({ fields: p.fields })).qrText;
    expect((await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, qr)).status).toBe('NEEDS_REVIEW');
    // Only Compliance (customers.review) confirms, and only with a reason.
    await expect(verifyCustomerAadhaarQr(t.db, ops.actor, c.id, qr, { confirmReason: 'Checked the voter ID and the old loan papers.' }))
      .rejects.toThrow(ForbiddenError);
    await expect(verifyCustomerAadhaarQr(t.db, compliance.actor, c.id, qr, { confirmReason: 'ok' })).rejects.toThrow(ValidationError);
    const r = await verifyCustomerAadhaarQr(t.db, compliance.actor, c.id, qr, { confirmReason: 'Checked the voter ID and the old loan papers.' });
    expect(r.status).toBe('VERIFIED');
    expect(await row(c.id)).toMatchObject({ aadhaarQrStatus: 'VERIFIED', dob: p.dob, aadhaarLast4: p.last4 });
    expect(await openAadhaarQrReviews(t.db, c.id)).toEqual([]);
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'customer.aadhaarQrVerified'), eq(auditLog.entityId, c.id)));
    expect(audit!.actorStaffId).toBe(compliance.actor.staffId);
    expect(audit!.reason).toBe('Checked the voter ID and the old loan papers.');
    expect(audit!.after).toMatchObject({ confirmedByCompliance: true });
  });

  it('Compliance confirms a possible duplicate: verified, flagged DUPLICATE_OVERRIDDEN with the reason and the CIDs on the timeline', async () => {
    const p = uniquePerson();
    const other = await imported({ dob: p.dob, aadhaarLast4: p.last4, fullName: 'Another Person Again', nameNormalised: 'another person again' });
    const c = await imported({ dob: p.dob, aadhaarLast4: null, fullName: p.fields.name, nameNormalised: p.fields.name.toLowerCase() });
    const qr = (await buildSecureQr({ fields: p.fields })).qrText;
    expect((await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, qr)).status).toBe('NEEDS_REVIEW');
    const r = await verifyCustomerAadhaarQr(t.db, compliance.actor, c.id, qr, { confirmReason: 'Different people: checked both files.' });
    expect(r.status).toBe('VERIFIED');
    const after = await row(c.id);
    expect(after.riskFlags).toContain('DUPLICATE_OVERRIDDEN');
    expect(after.duplicateOverrideReason).toBe('Different people: checked both files.');
    expect(after.aadhaarLast4).toBe(p.last4);
    const events = (await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, c.id))).map((e) => [e.kind, e.summary]);
    expect(events).toContainEqual(['DEDUPE_OVERRIDDEN', { candidateCids: [other.cid], reason: 'Different people: checked both files.' }]);
    expect(await openAadhaarQrReviews(t.db, c.id)).toEqual([]);
  });
});

describe('m11: Compliance closes a QR check after review, with a reason', () => {
  it('closes every open QR item for the customer, audited with the reason; the customer stays unverified', async () => {
    const c = await imported({ fullName: 'Ravi Shankar', nameNormalised: 'ravi shankar' });
    await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, (await buildSecureQr()).qrText);
    expect(await openAadhaarQrReviews(t.db, c.id)).toEqual(['customers.aadhaarQrMismatch']);
    await expect(closeAadhaarQrReview(t.db, ops.actor, c.id, { reason: 'Spoke to the branch, wrong card.' })).rejects.toThrow(ForbiddenError);
    await expect(closeAadhaarQrReview(t.db, compliance.actor, c.id, { reason: 'no' })).rejects.toThrow(ValidationError);
    expect(await closeAadhaarQrReview(t.db, compliance.actor, c.id, { reason: 'Spoke to the branch: the wrong card was scanned. 9876543210' })).toBe(1);
    expect(await openAadhaarQrReviews(t.db, c.id)).toEqual([]);
    expect(await row(c.id)).toMatchObject({ aadhaarQrStatus: 'UNVERIFIED', riskFlags: expect.arrayContaining(['AADHAAR_UNVERIFIED']) });
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'customer.aadhaarQrReviewClosed'), eq(auditLog.entityId, c.id)));
    expect(audit!.after).toEqual({ cid: c.cid, kinds: ['customers.aadhaarQrMismatch'] });
    expect(audit!.reason).not.toContain('9876543210');
    // Nothing open any more: a plain refusal.
    await expect(closeAadhaarQrReview(t.db, compliance.actor, c.id, { reason: 'Second close attempt.' })).rejects.toThrow(ValidationError);
  });
});

describe('the QR photo (I9 + N3: converted before the transaction, stored after the commit)', () => {
  it('prepareVerifiedQrPhoto converts the photo of a UIDAI-signed QR only; storeQrPhoto keeps it as the customer photo in the vault', async () => {
    const c = await imported();
    const photo = await prepareVerifiedQrPhoto((await buildSecureQr()).qrText);
    expect(photo?.mime).toBe('image/jpeg');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(await prepareVerifiedQrPhoto((await buildSecureQr({ privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() })).qrText)).toBeNull();
    expect(await prepareVerifiedQrPhoto((await buildSecureQr({ photo: null })).qrText)).toBeNull();
    expect(await prepareVerifiedQrPhoto('not a qr')).toBeNull();
    await storeQrPhoto(t.db, mem.s3, ops.actor, c.id, photo!);
    const [doc] = await photos(c.id);
    expect(doc).toMatchObject({ source: 'QR', mime: 'image/jpeg' });
    expect(doc!.s3Key.startsWith(`vault/customers/${c.id}/`)).toBe(true);
  });
});

describe('I-1: the second factor must have come with the record, not been typed just before the scan', () => {
  const legacy = (p: ReturnType<typeof uniquePerson>) =>
    imported({ dob: null, aadhaarLast4: null, fullName: p.fields.name, nameNormalised: p.fields.name.toLowerCase() });

  it('a phone added just before the scan does not count: pending Compliance, nothing filled, the open item stays open', async () => {
    const p = uniquePerson();
    const c = await legacy(p);
    await addPhone(c.id, '9000000011');
    const qr = (await buildSecureQr({ fields: p.fields, mobile: '9123400001' })).qrText;
    expect(await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, qr)).toEqual({ status: 'NEEDS_REVIEW', reason: 'NAME_ONLY' });
    // "I changed my number": the desk adds the QR's number, then scans again.
    await addCustomerPhone(t.db, ops.actor, c.id, { phone: '9123400001', isPrimary: false, whatsapp: false });
    const before = await identity(c.id);
    expect(await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, qr)).toEqual({ status: 'NEEDS_REVIEW', reason: 'NAME_ONLY' });
    expect(await identity(c.id)).toEqual(before);
    expect((await row(c.id)).aadhaarQrStatus).toBe('UNVERIFIED');
    expect(await openAadhaarQrReviews(t.db, c.id)).toEqual(['customers.aadhaarQrNameOnly']);
  });

  it('an original phone whose number was changed later does not count', async () => {
    const p = uniquePerson();
    const c = await legacy(p);
    const phone = await addPhone(c.id, '9000000012');
    await updateCustomerPhone(t.db, ops.actor, phone.id, { phone: '9123400002' });
    expect(await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, (await buildSecureQr({ fields: p.fields, mobile: '9123400002' })).qrText))
      .toEqual({ status: 'NEEDS_REVIEW', reason: 'NAME_ONLY' });
  });

  it('a date of birth typed in by an edit while unverified does not count: pending, nothing filled', async () => {
    const p = uniquePerson();
    const c = await legacy(p);
    await updateCustomer(t.db, ops.actor, c.id, { dob: p.dob }, c.version);
    const before = await identity(c.id);
    expect(await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, (await buildSecureQr({ fields: p.fields })).qrText))
      .toEqual({ status: 'NEEDS_REVIEW', reason: 'NAME_ONLY' });
    expect(await identity(c.id)).toEqual(before);
  });

  it('the last 4 typed in by an edit does not count either; an original phone still verifies', async () => {
    const p = uniquePerson();
    const c = await legacy(p);
    await updateCustomer(t.db, ops.actor, c.id, { aadhaarLast4: p.last4 }, c.version);
    const qr = (await buildSecureQr({ fields: p.fields, mobile: '9876543210' })).qrText;
    expect((await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, qr)).status).toBe('NEEDS_REVIEW');
    const q = uniquePerson();
    const d = await legacy(q);
    await addPhone(d.id, '9876543210');
    expect((await verifyCustomerAadhaarQr(t.db, ops.actor, d.id, (await buildSecureQr({ fields: q.fields, mobile: '9876543210' })).qrText)).status).toBe('VERIFIED');
  });

  it('a DOB and last 4 that came with the record still verify without a phone', async () => {
    const p = uniquePerson();
    const c = await imported({ dob: p.dob, aadhaarLast4: p.last4, fullName: p.fields.name, nameNormalised: p.fields.name.toLowerCase() });
    expect((await verifyCustomerAadhaarQr(t.db, ops.actor, c.id, (await buildSecureQr({ fields: p.fields })).qrText)).status).toBe('VERIFIED');
  });
});
