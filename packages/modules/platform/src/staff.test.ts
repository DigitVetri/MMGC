import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { makeStaff, seedBranch } from './testing/fixtures';
import { actionItems, auditLog, eq, and, isNull, passkeys, sessions, staff, staffRoles } from '@mmgc/db';
import { createActionItem } from './action-items';
import { createSession } from './auth/sessions';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, createStaff, getStaff, listAudit, listStaff, loginWithPin,
  resetStaffPasskeys, resetStaffPin, resetStaffTotp, setStaffActive, setStaffRoles, updateStaff,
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
  it('resetStaffPin and resetStaffTotp clear the lock escalation and close the repeated-lock alerts (D9)', async () => {
    for (const reset of [resetStaffPin, resetStaffTotp] as const) {
      const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
      await t.db.update(staff).set({ lockCount: 3, lastLockedAt: new Date() }).where(eq(staff.id, c.id));
      await createActionItem(t.db, { kind: 'security.repeatedLocks', assigneeRole: 'MD', entityId: c.id, dedupeKey: `security.repeatedLocks:${c.id}:MD` });
      await reset(t.db, md.actor, c.id);
      const [row] = await t.db.select().from(staff).where(eq(staff.id, c.id));
      expect(row).toMatchObject({ lockCount: 0, lastLockedAt: null });
      const open = await t.db.select().from(actionItems).where(and(eq(actionItems.entityId, c.id), isNull(actionItems.doneAt)));
      expect(open).toHaveLength(0);
    }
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

describe('fix round 1: passkeys and admin resets', () => {
  const addPk = (staffId: string, n = 1) =>
    t.db.insert(passkeys).values(Array.from({ length: n }, (_, i) => ({
      id: `pk-${staffId}-${i}`, staffId, publicKey: 'AQID', counter: 0, transports: ['internal'], deviceName: 'Phone',
    })));
  const pkCount = async (id: string) => (await t.db.select().from(passkeys).where(eq(passkeys.staffId, id))).length;
  const lastAudit = async (action: string, id: string) =>
    (await t.db.select().from(auditLog).where(and(eq(auditLog.action, action), eq(auditLog.entityId, id))))[0]!;

  it('resetStaffPin, resetStaffTotp and deactivation delete passkeys and audit the count', async () => {
    const a = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const b = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await addPk(a.id, 2); await addPk(b.id); await addPk(c.id);
    await resetStaffPin(t.db, md.actor, a.id);
    await resetStaffTotp(t.db, md.actor, b.id);
    await setStaffActive(t.db, md.actor, c.id, false);
    for (const x of [a, b, c]) expect(await pkCount(x.id)).toBe(0);
    expect((await lastAudit('staff.pin_reset', a.id)).after).toMatchObject({ passkeysRemoved: 2 });
    expect((await lastAudit('staff.totp_reset', b.id)).after).toMatchObject({ passkeysRemoved: 1 });
    expect((await lastAudit('staff.deactivated', c.id)).after).toMatchObject({ passkeysRemoved: 1 });
  });

  it('resetStaffPasskeys removes devices, revokes sessions and audits', async () => {
    const x = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await addPk(x.id, 2);
    await createSession(t.db, x.id, { mfaVerified: true });
    await resetStaffPasskeys(t.db, md.actor, x.id);
    expect(await pkCount(x.id)).toBe(0);
    expect(await t.db.select().from(sessions).where(and(eq(sessions.staffId, x.id), isNull(sessions.revokedAt)))).toHaveLength(0);
    expect((await lastAudit('staff.passkeys_reset', x.id)).after).toMatchObject({ passkeysRemoved: 2 });
  });

  it('resetStaffPasskeys guards: IT cannot reset an MD, nobody resets themselves, unknown id, collector refused', async () => {
    const m = await makeStaff(t.db, { roles: ['MD'] });
    await addPk(m.id);
    await expect(resetStaffPasskeys(t.db, it_.actor, m.id)).rejects.toThrow(ForbiddenError);
    await expect(resetStaffPasskeys(t.db, md.actor, md.id)).rejects.toThrow(ForbiddenError);
    await expect(resetStaffPasskeys(t.db, md.actor, randomUUID())).rejects.toThrow(NotFoundError);
    const col = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await expect(resetStaffPasskeys(t.db, col.actor, m.id)).rejects.toThrow(ForbiddenError);
    expect(await pkCount(m.id)).toBe(1);
  });

  it('listStaff and getStaff report passkeyCount', async () => {
    const x = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await addPk(x.id, 3);
    expect((await getStaff(t.db, x.id)).passkeyCount).toBe(3);
    expect((await listStaff(t.db)).find((r) => r.id === x.id)?.passkeyCount).toBe(3);
  });
});

describe('final review: privileged roles and audit IP', () => {
  const details = (over: Record<string, unknown> = {}) => ({ name: 'Someone', branchId, department: 'ACCOUNTS', isDepartmentHead: false, ...over });

  it('IT/HR cannot create an Appraiser, Accounts or Compliance user; an MD can', async () => {
    const hr = await makeStaff(t.db, { roles: ['HR_ADMIN'] });
    let n = 20;
    for (const actor of [it_.actor, hr.actor]) {
      for (const role of ['ACCOUNTS', 'APPRAISER', 'COMPLIANCE', 'OH']) {
        const err = await createStaff(t.db, actor, input({ mobile: `98431000${n++}`, roles: [role] })).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ForbiddenError);
        expect((err as Error).message).toBe('Only an MD can give or change the MD, OH, Appraiser, Accounts, Compliance, IT Admin or HR Admin roles.');
      }
    }
    await expect(createStaff(t.db, md.actor, input({ mobile: '9843100040', roles: ['ACCOUNTS'] }))).resolves.toBeDefined();
  });

  it('IT/HR cannot create an HR Admin or IT Admin; an MD can', async () => {
    const hr = await makeStaff(t.db, { roles: ['HR_ADMIN'] });
    let n = 50;
    for (const actor of [it_.actor, hr.actor]) {
      for (const role of ['HR_ADMIN', 'IT_ADMIN']) {
        await expect(createStaff(t.db, actor, input({ mobile: `98431000${n++}`, roles: [role] }))).rejects.toThrow(ForbiddenError);
      }
    }
    await expect(createStaff(t.db, md.actor, input({ mobile: '9843100060', roles: ['HR_ADMIN'] }))).resolves.toBeDefined();
  });

  it('IT/HR cannot edit, re-role, reset or deactivate an Accounts user', async () => {
    const hr = await makeStaff(t.db, { roles: ['HR_ADMIN'] });
    const acc = await makeStaff(t.db, { roles: ['ACCOUNTS'], totpSecret: 'JBSWY3DPEHPK3PXP' });
    await t.db.insert(passkeys).values({ id: `pk-acc-${acc.id}`, staffId: acc.id, publicKey: 'AQID', counter: 0, transports: ['internal'], deviceName: 'Phone' });
    for (const actor of [it_.actor, hr.actor]) {
      await expect(updateStaff(t.db, actor, acc.id, details())).rejects.toThrow(ForbiddenError);
      await expect(setStaffRoles(t.db, actor, acc.id, ['COLLECTION'])).rejects.toThrow(ForbiddenError);
      await expect(resetStaffPin(t.db, actor, acc.id)).rejects.toThrow(ForbiddenError);
      await expect(resetStaffTotp(t.db, actor, acc.id)).rejects.toThrow(ForbiddenError);
      await expect(resetStaffPasskeys(t.db, actor, acc.id)).rejects.toThrow(ForbiddenError);
      await expect(setStaffActive(t.db, actor, acc.id, false)).rejects.toThrow(ForbiddenError);
    }
    const [row] = await t.db.select().from(staff).where(eq(staff.id, acc.id));
    expect(row).toMatchObject({ active: true, pinIsStarter: false });
    expect(row!.totpEnabledAt).not.toBeNull();
    expect(await t.db.select().from(passkeys).where(eq(passkeys.staffId, acc.id))).toHaveLength(1);
    // An MD still can.
    await expect(resetStaffPin(t.db, md.actor, acc.id)).resolves.toBeDefined();
  });

  it('IT cannot give a collector the Compliance role', async () => {
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await expect(setStaffRoles(t.db, it_.actor, c.id, ['COLLECTION', 'COMPLIANCE'])).rejects.toThrow(ForbiddenError);
  });

  it('every staff admin audit row carries the actor IP', async () => {
    const actor = { ...md.actor, ip: '192.0.2.10' };
    const { staffId } = await createStaff(t.db, actor, input({ mobile: '9843100050' }));
    await updateStaff(t.db, actor, staffId, details({ department: 'COLLECTION' }));
    await setStaffRoles(t.db, actor, staffId, ['COLLECTION', 'FIELD_RUNNER']);
    await resetStaffPin(t.db, actor, staffId);
    await resetStaffTotp(t.db, actor, staffId);
    await resetStaffPasskeys(t.db, actor, staffId);
    await setStaffActive(t.db, actor, staffId, false);
    await setStaffActive(t.db, actor, staffId, true);
    const rows = await t.db.select({ action: auditLog.action, ip: auditLog.ip }).from(auditLog).where(eq(auditLog.entityId, staffId));
    expect(rows.map((r) => r.action).sort()).toEqual([
      'staff.activated', 'staff.created', 'staff.deactivated', 'staff.passkeys_reset', 'staff.pin_reset', 'staff.roles_changed', 'staff.totp_reset', 'staff.updated',
    ]);
    expect(rows.filter((r) => r.ip !== '192.0.2.10')).toEqual([]);
  });
});
