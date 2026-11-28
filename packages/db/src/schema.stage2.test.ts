import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestDb, type TestDb } from './testing';
import {
  aiCalls, branches, concerns, counters, customerEvents, customers, documents, idempotencyKeys, importBatches, kycSecrets, loanEvents,
  loans, staff,
} from './schema';
import { isCheckViolation, isRaisedException, isUniqueViolation } from './errors';

let t: TestDb;
let branchId: string;
let concernId: string;
let staffId: string;
let customerId: string;
const HASH = 'a'.repeat(64);

beforeAll(async () => {
  t = await createTestDb();
  const [b] = await t.db.insert(branches).values({ code: 'HO', name: 'Head Office' }).returning();
  branchId = b!.id;
  const [c] = await t.db.insert(concerns).values({ code: 'GRC', name: 'GRC' }).returning();
  concernId = c!.id;
  const [s] = await t.db.insert(staff).values({ name: 'S', mobile: '9000000001', pinHash: 'x', branchId, department: 'IT' }).returning();
  staffId = s!.id;
  const [cu] = await t.db.insert(customers).values({ cid: 'CID0001', branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning();
  customerId = cu!.id;
});
afterAll(async () => { await t.drop(); });

const customer = (over: Partial<typeof customers.$inferInsert> = {}) =>
  t.db.insert(customers).values({ cid: `CID${Math.floor(Math.random() * 1e8)}`, branchId, fullName: 'A', nameNormalised: 'a', ...over });

const loan = (over: Partial<typeof loans.$inferInsert> = {}) =>
  t.db.insert(loans).values({ customerId, concernId, type: 'GOLD', subHead: `GRC ${Math.floor(Math.random() * 1e8)}`, principalPaise: 100n, source: 'NATIVE', ...over }).returning();

describe('customers', () => {
  it('enforces the CID format and uniqueness', async () => {
    await expect(customer({ cid: 'CID01' })).rejects.toSatisfy(isCheckViolation);
    await expect(customer({ cid: 'X0001' })).rejects.toSatisfy(isCheckViolation);
    await expect(customer({ cid: 'CID0001' })).rejects.toSatisfy(isUniqueViolation);
  });
  it('keeps only 4 digits of Aadhaar on the customer', async () => {
    await expect(customer({ aadhaarLast4: '12345' })).rejects.toSatisfy(isCheckViolation);
    await expect(customer({ aadhaarLast4: '12a4' })).rejects.toSatisfy(isCheckViolation);
    await customer({ aadhaarLast4: '1234' });
  });
  it('an imported customer names its batch', async () => {
    await expect(customer({ source: 'IMPORT' })).rejects.toSatisfy(isCheckViolation);
  });
  it('refuses TRUNCATE', async () => {
    await expect(t.db.execute(sql`TRUNCATE customers CASCADE`)).rejects.toSatisfy(isRaisedException);
  });
});

describe('counters', () => {
  it('starts the CID counter at 1', async () => {
    const [r] = await t.db.select().from(counters).where(eq(counters.name, 'customer.cid'));
    expect(r!.nextValue).toBe(1);
  });
});

describe('kyc_secrets', () => {
  const secret = (over: Partial<typeof kycSecrets.$inferInsert> = {}) =>
    t.db.insert(kycSecrets).values({ customerId, kind: 'AADHAAR', ciphertext: 'v2.a.b.c', last4: '2346', lookupHash: HASH, ...over }).returning();
  it('accepts only v2 ciphertext and a proper last 4', async () => {
    await expect(secret({ ciphertext: 'v1.a.b.c' })).rejects.toSatisfy(isCheckViolation);
    await expect(secret({ kind: 'PAN', last4: '2346' })).rejects.toSatisfy(isCheckViolation);
    await expect(secret({ ifsc: 'SBIN0001234' })).rejects.toSatisfy(isCheckViolation);
  });
  it('can never be edited or deleted, only superseded once', async () => {
    const [row] = await secret();
    await expect(t.db.update(kycSecrets).set({ ciphertext: 'v2.x.y.z' }).where(eq(kycSecrets.id, row!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(kycSecrets).where(eq(kycSecrets.id, row!.id))).rejects.toSatisfy(isRaisedException);
    await expect(secret()).rejects.toSatisfy(isUniqueViolation); // one current Aadhaar
    await t.db.update(kycSecrets).set({ supersededAt: new Date() }).where(eq(kycSecrets.id, row!.id));
    await expect(t.db.update(kycSecrets).set({ supersededAt: new Date() }).where(eq(kycSecrets.id, row!.id))).rejects.toSatisfy(isRaisedException);
    await secret();
  });
});

describe('loans and loan_events', () => {
  it('sub-head numbers are unique per concern and money is non-negative', async () => {
    await loan({ subHead: 'GRC 5970' });
    await expect(loan({ subHead: 'GRC 5970' })).rejects.toSatisfy(isUniqueViolation);
    await expect(loan({ principalPaise: -1n })).rejects.toSatisfy(isCheckViolation);
  });
  it('loan events are append-only with one opening balance per loan', async () => {
    const [l] = await loan();
    const [e] = await t.db.insert(loanEvents).values({
      loanId: l!.id, seq: 1, kind: 'OPENING_BALANCE', eventDate: '2026-11-01', principalPaise: 100n, interestPaise: 5n,
    }).returning();
    await expect(t.db.insert(loanEvents).values({ loanId: l!.id, seq: 2, kind: 'OPENING_BALANCE', eventDate: '2026-11-01' }))
      .rejects.toSatisfy(isUniqueViolation);
    await expect(t.db.insert(loanEvents).values({ loanId: l!.id, seq: 3, kind: 'OPENING_BALANCE', eventDate: '2026-11-01', interestPaise: -1n }))
      .rejects.toSatisfy(isCheckViolation);
    await expect(t.db.update(loanEvents).set({ interestPaise: 0n }).where(eq(loanEvents.id, e!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(loanEvents).where(eq(loanEvents.id, e!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.execute(sql`TRUNCATE loan_events`)).rejects.toSatisfy(isRaisedException);
  });
});

describe('append-only logs', () => {
  it('customer_events and ai_calls reject UPDATE, DELETE and TRUNCATE', async () => {
    const [ev] = await t.db.insert(customerEvents).values({ customerId, kind: 'REGISTERED', actorStaffId: staffId }).returning();
    await expect(t.db.update(customerEvents).set({ kind: 'EDITED' }).where(eq(customerEvents.id, ev!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(customerEvents).where(eq(customerEvents.id, ev!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.execute(sql`TRUNCATE customer_events`)).rejects.toSatisfy(isRaisedException);
    const [ai] = await t.db.insert(aiCalls).values({ purpose: 'COLUMN_MAPPING', provider: 'fake', model: 'm', outcome: 'OK', latencyMs: 3 }).returning();
    await expect(t.db.update(aiCalls).set({ model: 'x' }).where(eq(aiCalls.id, ai!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(aiCalls).where(eq(aiCalls.id, ai!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.execute(sql`TRUNCATE ai_calls`)).rejects.toSatisfy(isRaisedException);
  });
});

describe('documents', () => {
  const doc = (over: Partial<typeof documents.$inferInsert> = {}) => t.db.insert(documents).values({
    customerId, type: 'PAN', category: 'IDENTITY', s3Key: `vault/${Math.random()}`, sha256: HASH, mime: 'image/jpeg', sizeBytes: 10, uploadedBy: staffId, ...over,
  }).returning();
  it('keeps one current document per type, verification and rejection consistent', async () => {
    const [d1] = await doc();
    await expect(doc()).rejects.toSatisfy(isUniqueViolation);
    await expect(doc({ type: 'PHOTO', verificationStatus: 'VERIFIED' })).rejects.toSatisfy(isCheckViolation);
    await expect(doc({ type: 'PHOTO', verificationStatus: 'REJECTED', verifiedBy: staffId, verifiedAt: new Date() })).rejects.toSatisfy(isCheckViolation);
    await expect(doc({ type: 'PHOTO', version: 2 })).rejects.toSatisfy(isCheckViolation);
    await t.db.update(documents).set({ supersededAt: new Date() }).where(eq(documents.id, d1!.id));
    await doc({ version: 2, supersedesId: d1!.id });
  });
});

describe('import_batches and idempotency_keys', () => {
  it('a file can be imported only once and committing needs an acceptance', async () => {
    const b = { fileName: 'a.xlsx', fileSha256: HASH, s3Key: 'imports/a', mime: 'x', sizeBytes: 10, uploadedBy: staffId };
    await t.db.insert(importBatches).values(b);
    await expect(t.db.insert(importBatches).values(b)).rejects.toSatisfy(isUniqueViolation);
    await expect(t.db.insert(importBatches).values({ ...b, fileSha256: 'b'.repeat(64), status: 'COMMITTED', committedAt: new Date() }))
      .rejects.toSatisfy(isCheckViolation);
  });
  it('idempotency keys are unique per staff and must look like a key', async () => {
    await t.db.insert(idempotencyKeys).values({ staffId, key: '0123456789abcdef', action: 'x.y' });
    await expect(t.db.insert(idempotencyKeys).values({ staffId, key: '0123456789abcdef', action: 'x.y' })).rejects.toSatisfy(isUniqueViolation);
    await expect(t.db.insert(idempotencyKeys).values({ staffId, key: 'short', action: 'x.y' })).rejects.toSatisfy(isCheckViolation);
  });
});

describe('mmgc_app role (D10)', () => {
  it('exists, can write data but cannot switch off a guard', async () => {
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE mmgc_app`);
      await tx.execute(sql`SELECT count(*) FROM customers`);
      await tx.execute(sql`SAVEPOINT s`);
      await expect(tx.execute(sql`ALTER TABLE customer_events DISABLE TRIGGER customer_events_no_change`)).rejects.toSatisfy(
        (e: unknown) => (e as { cause?: { code?: string } }).cause?.code === '42501', // insufficient_privilege: must be owner
      );
      await tx.execute(sql`ROLLBACK TO SAVEPOINT s`);
    });
  });
});
