// Track D: insurance policies (MD) — save = a new row, an edit withdraws the replaced one in the same transaction,
// withdraw with a reason once, the policy document into the vault (sniffed, ≤ 10 MB, photo metadata removed, exact key),
// served only through policyFileLocation → vaultPhotoResponse. Real DB.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, auditLog, custodyLocations, eq, insurancePolicies } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  POLICY_FILE_MAX_BYTES, isPolicyFileKey, listPolicies, policyFileLocation, savePolicy, uploadPolicyFile, withdrawPolicy,
} from './insurance';

let t: TestDb;
let md: TestStaff;
let oh: TestStaff;
let accounts: TestStaff;
let banker: TestStaff;
let branchId: string;
let otherBranchId: string;
let lockerId: string;
let otherLockerId: string;
let counterId: string;

type S3 = Parameters<typeof uploadPolicyFile>[1];
const fakeS3 = (opts: { fail?: boolean } = {}) => {
  const puts = new Map<string, Uint8Array>();
  const deleted: string[] = [];
  const s3 = {
    send: vi.fn(async (cmd: { constructor: { name: string }; input: { Key?: string; Body?: Uint8Array; Delete?: { Objects: { Key: string }[] } } }) => {
      if (cmd.constructor.name === 'DeleteObjectsCommand') deleted.push(...cmd.input.Delete!.Objects.map((o) => o.Key));
      else if (cmd.input.Key && cmd.input.Body) {
        if (opts.fail) throw new Error('S3 down');
        puts.set(cmd.input.Key, cmd.input.Body);
      }
      return {};
    }),
  } as unknown as S3;
  return { s3, puts, deleted };
};

const PDF = new Uint8Array(Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n'));
const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

beforeAll(async () => {
  t = await createTestDb();
  md = await makeStaff(t.db, { roles: ['MD'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  accounts = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  banker = await makeStaff(t.db, { roles: ['BANKER'] });
  branchId = md.actor.branchId;
  otherBranchId = (await seedBranch(t.db, 'B2')).id;
  counterId = (await t.db.select().from(custodyLocations).where(and(eq(custodyLocations.branchId, branchId), eq(custodyLocations.kind, 'COUNTER'))))[0]!.id;
  lockerId = (await t.db.insert(custodyLocations).values({ branchId, kind: 'LOCKER', code: 'L1', name: 'Locker 1', createdBy: md.id }).returning())[0]!.id;
  otherLockerId = (await t.db.insert(custodyLocations).values({ branchId: otherBranchId, kind: 'LOCKER', code: 'L9', name: 'Locker 9', createdBy: md.id }).returning())[0]!.id;
});
afterAll(async () => { await t.drop(); });

const base = {
  insurer: 'New India Assurance', policyNo: 'NIA-2026-001', coverPaise: '500000000', scope: 'LOCATIONS', branchId: null as string | null,
  locationIds: [] as string[] | null, validFrom: '2026-04-01', validTo: '2027-03-31',
};

describe('savePolicy', () => {
  it('only the MD saves a policy; it is a new ACTIVE row, audited', async () => {
    const input = { ...base, locationIds: [lockerId, counterId] };
    for (const who of [oh, accounts, banker]) await expect(savePolicy(t.db, who.actor, input)).rejects.toBeInstanceOf(ForbiddenError);
    const { policyId } = await savePolicy(t.db, md.actor, input);
    const [p] = await t.db.select().from(insurancePolicies).where(eq(insurancePolicies.id, policyId));
    expect(p).toMatchObject({ status: 'ACTIVE', coverPaise: 500_000_000n, scope: 'LOCATIONS', createdBy: md.id, fileKey: null });
    expect([...p!.locationIds!].sort()).toEqual([lockerId, counterId].sort());
    const [a] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'insurance.policy_saved'), eq(auditLog.entityId, policyId)));
    expect(a!.after).toMatchObject({ policyNo: 'NIA-2026-001', coverPaise: '500000000', scope: 'LOCATIONS' });
  });
  it('refuses lockers that do not exist, of another branch than the policy, or the same one twice; transit names no locker', async () => {
    await expect(savePolicy(t.db, md.actor, { ...base, locationIds: ['00000000-0000-4000-8000-000000000999'] })).rejects.toBeInstanceOf(ValidationError);
    await expect(savePolicy(t.db, md.actor, { ...base, branchId, locationIds: [lockerId, otherLockerId] })).rejects.toBeInstanceOf(ValidationError);
    await expect(savePolicy(t.db, md.actor, { ...base, locationIds: [lockerId, lockerId] })).rejects.toBeInstanceOf(ValidationError);
    await expect(savePolicy(t.db, md.actor, { ...base, scope: 'IN_TRANSIT', locationIds: [lockerId] })).rejects.toBeInstanceOf(ValidationError);
    await expect(savePolicy(t.db, md.actor, { ...base, validTo: '2026-03-31' })).rejects.toBeInstanceOf(ValidationError);
    await expect(savePolicy(t.db, md.actor, { ...base, coverPaise: '0', locationIds: [lockerId] })).rejects.toBeInstanceOf(ValidationError);
    // A new policy never names a stored file directly (the document comes through the upload route).
    await expect(savePolicy(t.db, md.actor, { ...base, locationIds: [lockerId], fileKey: 'vault/insurance-policies/x/y.pdf' })).rejects.toBeInstanceOf(ValidationError);
    // Locations of two branches are fine for an all-branch policy.
    await expect(savePolicy(t.db, md.actor, { ...base, policyNo: 'ALL-1', locationIds: [lockerId, otherLockerId] })).resolves.toBeTruthy();
  });
  it('an edit = a new row + the replaced one withdrawn in the same transaction (it keeps the replaced document)', async () => {
    const { policyId: first } = await savePolicy(t.db, md.actor, { ...base, policyNo: 'EDIT-1', scope: 'IN_TRANSIT', locationIds: null });
    const { s3 } = fakeS3();
    const { key } = await uploadPolicyFile(t.db, s3, md.actor, { policyId: first, file: { bytes: PDF, mime: 'application/pdf' } });
    // Another document cannot be named.
    await expect(savePolicy(t.db, md.actor, { ...base, policyNo: 'EDIT-1', scope: 'IN_TRANSIT', locationIds: null, replacesPolicyId: first, fileKey: `${key}x` }))
      .rejects.toBeInstanceOf(ValidationError);
    const { policyId: second } = await savePolicy(t.db, md.actor, {
      ...base, policyNo: 'EDIT-1', coverPaise: '600000000', scope: 'IN_TRANSIT', locationIds: null, replacesPolicyId: first, fileKey: key,
    });
    const rows = await t.db.select().from(insurancePolicies).where(eq(insurancePolicies.policyNo, 'EDIT-1'));
    expect(rows.find((r) => r.id === first)).toMatchObject({ status: 'WITHDRAWN', withdrawnBy: md.id });
    expect(rows.find((r) => r.id === first)!.withdrawReason).toMatch(/replaced/i);
    expect(rows.find((r) => r.id === second)).toMatchObject({ status: 'ACTIVE', coverPaise: 600_000_000n, replacesPolicyId: first, fileKey: key });
    // A withdrawn policy cannot be replaced again.
    await expect(savePolicy(t.db, md.actor, { ...base, policyNo: 'EDIT-1', scope: 'IN_TRANSIT', locationIds: null, replacesPolicyId: first }))
      .rejects.toBeInstanceOf(ConflictError);
  });
  it('an edited policy serves the document it kept, through every later edit; another policy cannot borrow it (I1)', async () => {
    const io = { ...base, policyNo: 'DOC-1', scope: 'IN_TRANSIT', locationIds: null };
    const { policyId: first } = await savePolicy(t.db, md.actor, io);
    const { key } = await uploadPolicyFile(t.db, fakeS3().s3, md.actor, { policyId: first, file: { bytes: PDF, mime: 'application/pdf' } });
    const { policyId: second } = await savePolicy(t.db, md.actor, { ...io, coverPaise: '600000000', replacesPolicyId: first, fileKey: key });
    const { policyId: third } = await savePolicy(t.db, md.actor, { ...io, coverPaise: '700000000', replacesPolicyId: second, fileKey: key });
    for (const id of [first, second, third]) {
      expect(await policyFileLocation(t.db, accounts.actor, id)).toEqual({ s3Key: key, mime: 'application/pdf', fileName: 'insurance-policy-DOC-1.pdf' });
    }
    // A policy outside that chain whose row names the same key is refused (the key's policy must be the row or its ancestor).
    const { policyId: other } = await savePolicy(t.db, md.actor, { ...io, policyNo: 'DOC-2' });
    await t.db.update(insurancePolicies).set({ fileKey: key }).where(eq(insurancePolicies.id, other));
    await expect(policyFileLocation(t.db, md.actor, other)).rejects.toBeInstanceOf(NotFoundError);
  });
  it('two MDs replacing the same policy at once: one wins, the other is refused (separate connections)', async () => {
    const { policyId } = await savePolicy(t.db, md.actor, { ...base, policyNo: 'RACE-1', scope: 'IN_TRANSIT', locationIds: null });
    const md2 = await makeStaff(t.db, { roles: ['MD'] });
    const edit = (who: TestStaff) => savePolicy(t.db, who.actor, { ...base, policyNo: 'RACE-1', scope: 'IN_TRANSIT', locationIds: null, replacesPolicyId: policyId });
    const r = await Promise.allSettled([edit(md), edit(md2)]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(r.find((x) => x.status === 'rejected')!.reason).toBeInstanceOf(ConflictError);
    const live = await t.db.select().from(insurancePolicies).where(and(eq(insurancePolicies.policyNo, 'RACE-1'), eq(insurancePolicies.status, 'ACTIVE')));
    expect(live).toHaveLength(1);
  });
});

describe('withdrawPolicy (two-step on screen; once, with a reason)', () => {
  it('MD only, reason required, once; audited with the reason', async () => {
    const { policyId } = await savePolicy(t.db, md.actor, { ...base, policyNo: 'WD-1', scope: 'IN_TRANSIT', locationIds: null });
    await expect(withdrawPolicy(t.db, oh.actor, { policyId, reason: 'Cancelled by the insurer' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(withdrawPolicy(t.db, md.actor, { policyId, reason: ' ' })).rejects.toBeInstanceOf(ValidationError);
    await withdrawPolicy(t.db, md.actor, { policyId, reason: 'Cancelled by the insurer' });
    const [p] = await t.db.select().from(insurancePolicies).where(eq(insurancePolicies.id, policyId));
    expect(p).toMatchObject({ status: 'WITHDRAWN', withdrawnBy: md.id, withdrawReason: 'Cancelled by the insurer' });
    await expect(withdrawPolicy(t.db, md.actor, { policyId, reason: 'Again' })).rejects.toBeInstanceOf(ConflictError);
    await expect(withdrawPolicy(t.db, md.actor, { policyId: '00000000-0000-4000-8000-000000000999', reason: 'Nope nope' })).rejects.toBeInstanceOf(NotFoundError);
    const [a] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'insurance.policy_withdrawn'), eq(auditLog.entityId, policyId)));
    expect(a!.reason).toBe('Cancelled by the insurer');
  });
  it('a rollback after a failure leaves the policy active (the body’s transaction)', async () => {
    const { policyId } = await savePolicy(t.db, md.actor, { ...base, policyNo: 'WD-RB', scope: 'IN_TRANSIT', locationIds: null });
    await expect(t.db.transaction(async (tx) => {
      await withdrawPolicy(tx, md.actor, { policyId, reason: 'Will roll back' });
      throw new Error('boom');
    })).rejects.toThrow('boom');
    const [p] = await t.db.select().from(insurancePolicies).where(eq(insurancePolicies.id, policyId));
    expect(p!.status).toBe('ACTIVE');
  });
});

describe('listPolicies', () => {
  it('insurance.view (MD, OH, Accounts); active first; a branch policy of another branch is not shown to a branch-limited viewer', async () => {
    await expect(listPolicies(t.db, banker.actor)).rejects.toBeInstanceOf(ForbiddenError);
    const rows = await listPolicies(t.db, accounts.actor);
    expect(rows.length).toBeGreaterThan(0);
    const firstWithdrawn = rows.findIndex((r) => r.status === 'WITHDRAWN');
    expect(rows.slice(firstWithdrawn).every((r) => r.status === 'WITHDRAWN')).toBe(true);
    expect(rows.find((r) => r.policyNo === 'EDIT-1' && r.status === 'ACTIVE')).toMatchObject({ hasFile: true, scope: 'IN_TRANSIT', coverPaise: 600_000_000n });
  });
});

describe('uploadPolicyFile + policyFileLocation', () => {
  it('MD only; PDF or photo sniffed from the bytes, ≤ 10 MB; once per policy; exact key; storage first, a failure leaves nothing', async () => {
    const { policyId } = await savePolicy(t.db, md.actor, { ...base, policyNo: 'FILE-1', scope: 'IN_TRANSIT', locationIds: null });
    const { s3, puts } = fakeS3();
    await expect(uploadPolicyFile(t.db, s3, oh.actor, { policyId, file: { bytes: PDF, mime: 'application/pdf' } })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(uploadPolicyFile(t.db, s3, md.actor, { policyId, file: { bytes: new Uint8Array([1, 2, 3, 4]), mime: 'application/pdf' } })).rejects.toBeInstanceOf(ValidationError);
    await expect(uploadPolicyFile(t.db, s3, md.actor, { policyId, file: { bytes: new Uint8Array(POLICY_FILE_MAX_BYTES + 1), mime: 'application/pdf' } })).rejects.toBeInstanceOf(ValidationError);
    await expect(uploadPolicyFile(t.db, s3, md.actor, { policyId: 'not-a-uuid', file: { bytes: PDF, mime: 'application/pdf' } })).rejects.toBeInstanceOf(NotFoundError);
    const failing = fakeS3({ fail: true });
    await expect(uploadPolicyFile(t.db, failing.s3, md.actor, { policyId, file: { bytes: PDF, mime: 'application/pdf' } })).rejects.toThrow('S3 down');
    expect((await t.db.select().from(insurancePolicies).where(eq(insurancePolicies.id, policyId)))[0]!.fileKey).toBeNull();
    const { key } = await uploadPolicyFile(t.db, s3, md.actor, { policyId, file: { bytes: PNG, mime: 'image/png' } });
    expect(isPolicyFileKey(policyId, key)).toBe(true);
    expect(key).toMatch(new RegExp(`^vault/insurance-policies/${policyId}/[0-9a-f-]{36}\\.png$`));
    expect(puts.has(key)).toBe(true);
    // Once: the document never changes (withdraw and save a new policy instead); the extra object is removed.
    const again = fakeS3();
    await expect(uploadPolicyFile(t.db, again.s3, md.actor, { policyId, file: { bytes: PDF, mime: 'application/pdf' } })).rejects.toBeInstanceOf(ConflictError);
    expect(again.puts.size).toBe(0);
    // Served through the locator: insurance.view, exact key, file name without personal data.
    const loc = await policyFileLocation(t.db, accounts.actor, policyId);
    expect(loc).toMatchObject({ s3Key: key, mime: 'image/png' });
    expect(loc.fileName).toMatch(/^insurance-policy-FILE-1\.png$/);
    await expect(policyFileLocation(t.db, banker.actor, policyId)).rejects.toBeInstanceOf(ForbiddenError);
    const { policyId: noFile } = await savePolicy(t.db, md.actor, { ...base, policyNo: 'FILE-2', scope: 'IN_TRANSIT', locationIds: null });
    await expect(policyFileLocation(t.db, md.actor, noFile)).rejects.toBeInstanceOf(NotFoundError);
    await expect(policyFileLocation(t.db, md.actor, 'x')).rejects.toBeInstanceOf(NotFoundError);
  });
  it('the key check is exact (never a prefix)', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const good = `vault/insurance-policies/${id}/22222222-2222-4222-8222-222222222222.pdf`;
    expect(isPolicyFileKey(id, good)).toBe(true);
    for (const bad of [`${good}x`, `vault/insurance-policies/${id}/../x.pdf`, `vault/insurance-policies/${id}/a.pdf`,
      `vault/insurance-policies/33333333-3333-4333-8333-333333333333/22222222-2222-4222-8222-222222222222.pdf`,
      `vault/insurance-policies/${id}/22222222-2222-4222-8222-222222222222.exe`]) expect(isPolicyFileKey(id, bad)).toBe(false);
  });
  it('a stored key that is not this policy’s exact key is never served', async () => {
    const { policyId } = await savePolicy(t.db, md.actor, { ...base, policyNo: 'FILE-3', scope: 'IN_TRANSIT', locationIds: null });
    await t.db.update(insurancePolicies).set({ fileKey: 'vault/customers/x/aadhaar.pdf' }).where(eq(insurancePolicies.id, policyId));
    await expect(policyFileLocation(t.db, md.actor, policyId)).rejects.toBeInstanceOf(NotFoundError);
  });
});
