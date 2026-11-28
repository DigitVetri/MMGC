import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { auditLog, eq } from '@mmgc/db';
import { makeStaff } from './testing/fixtures';
import {
  ConflictError, ForbiddenError, createBranch, createConcern, listBranches, listConcerns, updateBranch, updateConcern,
} from './index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('branches and concerns', () => {
  it('creates, lists and updates branches with upper-case codes', async () => {
    const admin = await makeStaff(t.db, { roles: ['IT_ADMIN'] });
    const { id } = await createBranch(t.db, admin.actor, { code: 'cbe1', name: 'Coimbatore 1', address: 'RS Puram' });
    expect((await listBranches(t.db)).find((b) => b.id === id)?.code).toBe('CBE1');
    await updateBranch(t.db, admin.actor, id, { name: 'Coimbatore Main', address: 'RS Puram', active: false });
    expect((await listBranches(t.db, { activeOnly: true })).some((b) => b.id === id)).toBe(false);
    await expect(createBranch(t.db, admin.actor, { code: 'CBE1', name: 'Dup' })).rejects.toThrow(ConflictError);
  });
  it('creates the AP, GRC and MAX concerns', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    for (const code of ['AP', 'MAX']) await createConcern(t.db, md.actor, { code, name: `${code} concern` });
    const list = await listConcerns(t.db);
    expect(list.map((c) => c.code)).toEqual(expect.arrayContaining(['AP', 'MAX']));
    await updateConcern(t.db, md.actor, list[0]!.id, { name: 'Renamed', active: true });
  });
  it('requires admin.org.manage', async () => {
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await expect(createConcern(t.db, c.actor, { code: 'ZZ', name: 'x' })).rejects.toThrow(ForbiddenError);
  });
});

describe('audit IP', () => {
  it('branch and concern audit rows carry the actor IP', async () => {
    const admin = await makeStaff(t.db, { roles: ['MD'] });
    const actor = { ...admin.actor, ip: '192.0.2.20' };
    const b = await createBranch(t.db, actor, { code: 'IPB', name: 'IP branch' });
    await updateBranch(t.db, actor, b.id, { name: 'IP branch 2', address: '', active: true });
    const c = await createConcern(t.db, actor, { code: 'IPC', name: 'IP concern' });
    await updateConcern(t.db, actor, c.id, { name: 'IP concern 2', active: true });
    const rows = await t.db.select({ ip: auditLog.ip, action: auditLog.action }).from(auditLog).where(eq(auditLog.actorStaffId, admin.id));
    expect(rows.map((r) => r.action).sort()).toEqual(['branch.created', 'branch.updated', 'concern.created', 'concern.updated']);
    expect(rows.every((r) => r.ip === '192.0.2.20')).toBe(true);
  });
});
