import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { makeStaff, seedBranch } from './testing/fixtures';
import {
  ConflictError, ForbiddenError, ValidationError, createStaff, getStaff, listAudit, listStaff, loginWithPin,
  resetStaffPin, setStaffActive, setStaffRoles, updateStaff,
} from './index';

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
    } finally {
      await t2.drop();
    }
  });
});
