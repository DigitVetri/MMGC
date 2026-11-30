import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { branches, customerEvents, customers, eq, kycSecrets } from '@mmgc/db';
import { ForbiddenError, NotFoundError, decryptSecret, isSensitiveKey, lookupHash } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { ensureCidCounterAbove, nextCid } from './cid';
import { customerScope, getCustomerRef } from './access';
import { recordCustomerEvent } from './events';
import { storeKycSecret, vaultAad } from './vault';

let t: TestDb;
let ops: TestStaff;
let compliance: TestStaff;
let custId: string;
let otherBranchCustId: string;
beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
  const [b2] = await t.db.insert(branches).values({ code: 'B2', name: 'B2' }).returning();
  const [c1] = await t.db.insert(customers).values({ cid: 'CID9001', branchId: ops.actor.branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning();
  const [c2] = await t.db.insert(customers).values({ cid: 'CID9002', branchId: b2!.id, fullName: 'Selvi', nameNormalised: 'selvi' }).returning();
  custId = c1!.id;
  otherBranchCustId = c2!.id;
});
afterAll(async () => { await t.drop(); });

describe('CID counter', () => {
  it('hands out CID0001, CID0002 … and never the same twice under concurrency', async () => {
    expect(await nextCid(t.db)).toBe('CID0001');
    const many = await Promise.all(Array.from({ length: 10 }, () => t.db.transaction((tx) => nextCid(tx))));
    expect(new Set(many).size).toBe(10);
  });
  it('continues after the highest imported CID and never goes backwards', async () => {
    await ensureCidCounterAbove(t.db, 'CID0187');
    expect(await nextCid(t.db)).toBe('CID0188');
    await ensureCidCounterAbove(t.db, 'CID0005');
    expect(await nextCid(t.db)).toBe('CID0189');
    await expect(ensureCidCounterAbove(t.db, 'X12')).rejects.toThrow();
  });
});

describe('vault', () => {
  it('stores ciphertext bound to the customer and kind, with last 4 and a lookup hash', async () => {
    const r = await storeKycSecret(t.db, ops.actor, { customerId: custId, kind: 'AADHAAR', value: '2341 2341 2346' });
    const [row] = await t.db.select().from(kycSecrets).where(eq(kycSecrets.id, r.id));
    expect(row!.last4).toBe('2346');
    expect(row!.lookupHash).toBe(lookupHash('AADHAAR', '234123412346'));
    expect(row!.ciphertext.startsWith('v2.')).toBe(true);
    expect(row!.ciphertext).not.toContain('2346');
    expect(decryptSecret(row!.ciphertext, vaultAad(custId, 'AADHAAR'))).toBe('234123412346');
    expect(() => decryptSecret(row!.ciphertext, vaultAad(otherBranchCustId, 'AADHAAR'))).toThrow();
  });
  it('replaces the current value (history kept) and validates the value', async () => {
    await storeKycSecret(t.db, ops.actor, { customerId: custId, kind: 'PAN', value: 'abcpe1234f' });
    const second = await storeKycSecret(t.db, ops.actor, { customerId: custId, kind: 'PAN', value: 'ABCPE1234G' });
    const rows = await t.db.select().from(kycSecrets).where(eq(kycSecrets.customerId, custId));
    const pans = rows.filter((r) => r.kind === 'PAN');
    expect(pans).toHaveLength(2);
    expect(pans.find((p) => p.supersededAt === null)!.id).toBe(second.id);
    expect(pans.find((p) => p.id === second.id)!.last4).toBe('234G');
    await expect(storeKycSecret(t.db, ops.actor, { customerId: custId, kind: 'PAN', value: 'BAD' })).rejects.toThrow(/PAN/);
    await expect(storeKycSecret(t.db, ops.actor, { customerId: custId, kind: 'AADHAAR', value: '234123412345' })).rejects.toThrow(/Aadhaar/);
    await storeKycSecret(t.db, ops.actor, { customerId: custId, kind: 'BANK_ACCOUNT', value: '1234 5678 9012', ifsc: 'sbin0001234', bankName: 'SBI' });
  });
});

describe('vault access (T0 review)', () => {
  it('needs customers.create or customers.edit', async () => {
    const appraiser = await makeStaff(t.db, { roles: ['APPRAISER'] });
    await expect(storeKycSecret(t.db, appraiser.actor, { customerId: custId, kind: 'BANK_ACCOUNT', value: '123456789012' })).rejects.toThrow(ForbiddenError);
    await storeKycSecret(t.db, compliance.actor, { customerId: custId, kind: 'BANK_ACCOUNT', value: '123456789013' }); // customers.edit
  });
  it('only for a customer in the actor\'s branch (out of branch looks like not found)', async () => {
    await expect(storeKycSecret(t.db, ops.actor, { customerId: otherBranchCustId, kind: 'BANK_ACCOUNT', value: '123456789012' })).rejects.toThrow(NotFoundError);
    await expect(storeKycSecret(t.db, ops.actor, { customerId: crypto.randomUUID(), kind: 'BANK_ACCOUNT', value: '123456789012' })).rejects.toThrow(NotFoundError);
    await storeKycSecret(t.db, compliance.actor, { customerId: otherBranchCustId, kind: 'BANK_ACCOUNT', value: '123456789012' });
  });
  it('revealKycSecret returns the value under a denylisted key, so it is masked anywhere it is stored', () => {
    // Type-level contract: { secret: string }. `secret` is denylisted.
    const shape: Awaited<ReturnType<typeof import('./customers').revealKycSecret>> = { secret: 'x' };
    expect(Object.keys(shape).every(isSensitiveKey)).toBe(true);
  });
});

describe('customer events', () => {
  it('appends a timeline entry with masked summary', async () => {
    await recordCustomerEvent(t.db, { customerId: custId, kind: 'KYC_REVEALED', actorStaffId: compliance.id, summary: { kind: 'AADHAAR', aadhaarNumber: '234123412346' } });
    const [ev] = await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, custId));
    expect(ev!.summary).toEqual({ kind: 'AADHAAR', aadhaarNumber: '***' });
  });
});

describe('branch-scoped access (D1)', () => {
  it('a branch role sees only its branch; out-of-branch looks like not found', async () => {
    expect((await getCustomerRef(t.db, ops.actor, 'CID9001')).id).toBe(custId);
    await expect(getCustomerRef(t.db, ops.actor, 'CID9002')).rejects.toThrow(NotFoundError);
    await expect(getCustomerRef(t.db, ops.actor, otherBranchCustId)).rejects.toThrow(NotFoundError);
    expect((await getCustomerRef(t.db, compliance.actor, 'CID9002')).id).toBe(otherBranchCustId);
    expect(customerScope(ops.actor)).toEqual({ branchId: ops.actor.branchId });
    expect(customerScope(compliance.actor)).toEqual({ branchId: null });
  });
  it('needs the permission', async () => {
    const it = await makeStaff(t.db, { roles: ['IT_ADMIN'] });
    await expect(getCustomerRef(t.db, it.actor, 'CID9001')).rejects.toThrow(/permission/);
  });
});
