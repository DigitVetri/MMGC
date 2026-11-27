import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { makeStaff, seedBranch } from './testing/fixtures';
import { eq, staff, staffRoles } from '@mmgc/db';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, createStaff, getStaff, listAudit, listStaff, loginWithPin,
  resetStaffPin, resetStaffTotp, setStaffActive, setStaffRoles, updateStaff,
} from './index';
import { randomUUID } from 'node:crypto';

let t: TestDb;
let md: Awaited<ReturnType<typeof makeStaff>>;
let it_: Awaited<ReturnType<typeof makeStaff>>;
let branchId: string;
beforeAll(async () => {
  t = await createTestDb();
  md = await makeStaff(t.db, { roles: ['MD'], name: 'First MD' });
  it_ = await makeStaff(t.db, { roles: ['IT_ADMIN'], name: 'IT Person' });
  branchId = (await seedBranch(t.db)).id;
});
afterAll(async () => { await t.drop(); });

const input = (over: Record<string, unknown> = {}) => ({
  name: 'Dheepak', mobile: '98431 00001', branchId, department: 'COLLECTION', isDepartmentHead: false,
  roles: ['COLLECTION'], ...over,
});

describe('createStaff', () => {
  it('creates staff with a starter PIN that works once', async () => {
    const { staffId, starterPin } = await createStaff(t.db, it_.actor, input());
    expect(starterPin).toMatch(/^\d{6}$/);
    const row = await getStaff(t.db, staffId);
    expect(row).toMatchObject({ name: 'Dheepak', mobile: '9843100001', roles: ['COLLECTION'], pinIsStarter: true });
    const login = await loginWithPin(t.db, { mobile: '9843100001', pin: starterPin });
    expect(login).toMatchObject({ ok: true, mustChangePin: true });
    const audit = await listAudit(t.db, { entityType: 'staff', entityId: staffId });
    expect(audit.map((a) => a.action)).toContain('staff.created');
    expect(JSON.stringify(audit, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))).not.toContain(starterPin);
  });
  it('validates input with field messages', async () => {
    await expect(createStaff(t.db, it_.actor, input({ mobile: '123', roles: [] }))).rejects.toSatisfy(
      (e: unknown) => e instanceof ValidationError && 'mobile' in e.fieldErrors && 'roles' in e.fieldErrors,
    );
  });
  it('rejects a duplicate mobile', async () => {
    await expect(createStaff(t.db, it_.actor, input())).rejects.toThrow(ConflictError);
  });
  it('only an MD can create an MD', async () => {
    await expect(createStaff(t.db, it_.actor, input({ mobile: '9843100002', roles: ['MD'] }))).rejects.toThrow(ForbiddenError);
    await expect(createStaff(t.db, md.actor, input({ mobile: '9843100002', roles: ['MD'] }))).resolves.toBeDefined();
  });
  it('a collector cannot manage staff', async () => {
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await expect(createStaff(t.db, c.actor, input({ mobile: '9843100003' }))).rejects.toThrow(ForbiddenError);
  });
});

describe('roles, activation and resets', () => {
  it('cannot change your own roles or deactivate yourself', async () => {
    await expect(setStaffRoles(t.db, it_.actor, it_.id, ['COLLECTION'])).rejects.toThrow(ForbiddenError);
    await expect(setStaffActive(t.db, it_.actor, it_.id, false)).rejects.toThrow(ForbiddenError);
  });
  it('keeps at least one active MD', async () => {
    const md2 = await makeStaff(t.db, { roles: ['MD'] });
    const all = (await listStaff(t.db)).filter((s) => s.roles.includes('MD') && s.active);
    for (const m of all) if (m.id !== md2.id && m.id !== md.id) await setStaffActive(t.db, md.actor, m.id, false);
    await setStaffActive(t.db, md2.actor, md.id, false);
    await expect(setStaffActive(t.db, md.actor, md2.id, false)).rejects.toThrow(/at least one active MD/);
  });
  it('resetStaffPin gives a new starter PIN and unlocks', async () => {
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const { starterPin } = await resetStaffPin(t.db, it_.actor, c.id);
    expect((await loginWithPin(t.db, { mobile: c.mobile, pin: c.pin })).ok).toBe(false);
    expect(await loginWithPin(t.db, { mobile: c.mobile, pin: starterPin })).toMatchObject({ ok: true, mustChangePin: true });
  });
  it('updateStaff changes details and is audited', async () => {
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await updateStaff(t.db, it_.actor, c.id, { name: 'Anand K', branchId, department: 'COLLECTION', isDepartmentHead: true });
    expect(await getStaff(t.db, c.id)).toMatchObject({ name: 'Anand K', isDepartmentHead: true });
    expect((await listAudit(t.db, { entityId: c.id }))[0]!.action).toBe('staff.updated');
  });
  it('listStaff searches by name or mobile digits', async () => {
    expect((await listStaff(t.db, { q: 'dheep' })).map((s) => s.name)).toContain('Dheepak');
    expect((await listStaff(t.db, { q: '3100001' })).map((s) => s.name)).toContain('Dheepak');
  });
});

describe('MD concurrency', () => {
  it('two MDs deactivating each other leave at least one active MD', async () => {
    const t2 = await createTestDb();
    try {
      const a = await makeStaff(t2.db, { roles: ['MD'] });
      const b = await makeStaff(t2.db, { roles: ['MD'] });
      const results = await Promise.allSettled([
        setStaffActive(t2.db, a.actor, b.id, false),
        setStaffActive(t2.db, b.actor, a.id, false),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const active = (await listStaff(t2.db)).filter((s) => s.roles.includes('MD'));
      expect(active.length).toBeGreaterThanOrEqual(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    } finally {
      await t2.drop();
    }
  });
});

describe('fix round 1', () => {
  const details = (over: Record<string, unknown> = {}) => ({ name: 'Someone', branchId, department: 'COLLECTION', isDepartmentHead: false, ...over });

  it('resetStaffTotp clears counters and the lock', async () => {
    const c = await makeStaff(t.db, { roles: ['COLLECTION'], totpSecret: 'JBSWY3DPEHPK3PXP' });
    await t.db.update(staff).set({ failedPinAttempts: 4, failedTotpAttempts: 3, lockedUntil: new Date(Date.now() + 3_600_000) }).where(eq(staff.id, c.id));
    await resetStaffTotp(t.db, it_.actor, c.id);
    const [row] = await t.db.select().from(staff).where(eq(staff.id, c.id));
    expect(row).toMatchObject({ failedPinAttempts: 0, failedTotpAttempts: 0, lockedUntil: null, totpEnabledAt: null });
  });
  it('updateStaff refuses editing yourself', async () => {
    await expect(updateStaff(t.db, it_.actor, it_.id, details())).rejects.toThrow(/cannot change your own staff record/);
  });
  it('dedupes duplicate roles on create and setStaffRoles', async () => {
    const { staffId } = await createStaff(t.db, md.actor, input({ mobile: '9843100010', roles: ['COLLECTION', 'COLLECTION'] }));
    expect((await getStaff(t.db, staffId)).roles).toEqual(['COLLECTION']);
    await setStaffRoles(t.db, md.actor, staffId, ['ACCOUNTS', 'ACCOUNTS']);
    expect((await getStaff(t.db, staffId)).roles).toEqual(['ACCOUNTS']);
  });
  it('unknown or inactive branch gives a plain message', async () => {
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const pick = (e: unknown) => e instanceof ValidationError && e.fieldErrors.branchId === 'Pick a branch';
    await expect(createStaff(t.db, it_.actor, input({ mobile: '9843100011', branchId: randomUUID() }))).rejects.toSatisfy(pick);
    await expect(updateStaff(t.db, it_.actor, c.id, details({ branchId: randomUUID() }))).rejects.toSatisfy(pick);
    const closed = await seedBranch(t.db, 'OLD');
    const { branches } = await import('@mmgc/db');
    await t.db.update(branches).set({ active: false }).where(eq(branches.id, closed.id));
    await expect(createStaff(t.db, it_.actor, input({ mobile: '9843100012', branchId: closed.id }))).rejects.toSatisfy(pick);
    await expect(updateStaff(t.db, it_.actor, c.id, details({ branchId: closed.id }))).rejects.toSatisfy(pick);
  });
  it('unknown staff id gives NotFound and no audit row', async () => {
    const ghost = randomUUID();
    await expect(setStaffRoles(t.db, md.actor, ghost, ['COLLECTION'])).rejects.toThrow(NotFoundError);
    await expect(setStaffActive(t.db, md.actor, ghost, false)).rejects.toThrow(NotFoundError);
    await expect(resetStaffPin(t.db, md.actor, ghost)).rejects.toThrow(NotFoundError);
    await expect(resetStaffTotp(t.db, md.actor, ghost)).rejects.toThrow(NotFoundError);
    expect(await listAudit(t.db, { entityId: ghost })).toHaveLength(0);
  });
  it('listStaff search escapes backslash and wildcards', async () => {
    await expect(listStaff(t.db, { q: 'abc\\' })).resolves.toEqual([]);
    await expect(listStaff(t.db, { q: '50%' })).resolves.toEqual([]);
    expect((await listStaff(t.db)).length).toBeGreaterThan(0);
    expect(await listStaff(t.db, { q: '%' })).toEqual([]);
  });
  it('IT/HR cannot touch an MD', async () => {
    const hr = await makeStaff(t.db, { roles: ['HR_ADMIN'] });
    const target = await makeStaff(t.db, { roles: ['MD'] });
    const off = await makeStaff(t.db, { roles: ['MD'], active: false });
    for (const actor of [it_.actor, hr.actor]) {
      await expect(updateStaff(t.db, actor, target.id, details())).rejects.toThrow(ForbiddenError);
      await expect(resetStaffPin(t.db, actor, target.id)).rejects.toThrow(ForbiddenError);
      await expect(resetStaffTotp(t.db, actor, target.id)).rejects.toThrow(ForbiddenError);
      await expect(setStaffActive(t.db, actor, off.id, true)).rejects.toThrow(ForbiddenError);
    }
  });
  it('removing MD from the last active MD is refused', async () => {
    const t2 = await createTestDb();
    try {
      const a = await makeStaff(t2.db, { roles: ['MD'] });
      const b = await makeStaff(t2.db, { roles: ['MD'] });
      await setStaffActive(t2.db, a.actor, b.id, false);
      const other = await makeStaff(t2.db, { roles: ['MD'], active: false });
      await expect(setStaffRoles(t2.db, other.actor, a.id, ['COLLECTION'])).rejects.toThrow(ConflictError);
      expect((await t2.db.select().from(staffRoles).where(eq(staffRoles.staffId, a.id))).map((r) => r.role)).toEqual(['MD']);
    } finally {
      await t2.drop();
    }
  });
  it('two MDs removing MD from each other: exactly one succeeds', async () => {
    const t2 = await createTestDb();
    try {
      const a = await makeStaff(t2.db, { roles: ['MD'] });
      const b = await makeStaff(t2.db, { roles: ['MD'] });
      const results = await Promise.allSettled([
        setStaffRoles(t2.db, a.actor, b.id, ['COLLECTION']),
        setStaffRoles(t2.db, b.actor, a.id, ['COLLECTION']),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    } finally {
      await t2.drop();
    }
  });
});
