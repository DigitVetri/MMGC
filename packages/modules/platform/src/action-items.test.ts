import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { branches } from '@mmgc/db';
import { completeActionItem, completeActionItemsByDedupeKey, createActionItem, listMyActionItems } from './action-items';
import { latestJobRun, recordJobRun } from './job-runs';
import { makeStaff, type TestStaff } from './testing/fixtures';

let t: TestDb;
let compliance: TestStaff;
let ops: TestStaff;
let otherBranch: string;
beforeAll(async () => {
  t = await createTestDb();
  compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  const [b] = await t.db.insert(branches).values({ code: 'B2', name: 'B2' }).returning();
  otherBranch = b!.id;
});
afterAll(async () => { await t.drop(); });

describe('action items', () => {
  it('reaches the named person or everyone with the role, oldest first', async () => {
    await createActionItem(t.db, { kind: 'documents.mismatch', assigneeRole: 'COMPLIANCE', href: '/customers/CID0001', params: { cid: 'CID0001' } });
    await createActionItem(t.db, { kind: 'customer360.mention', assigneeStaffId: ops.id, params: { by: 'Ravi' } });
    const mine = await listMyActionItems(t.db, compliance.actor);
    expect(mine.map((i) => i.kind)).toEqual(['documents.mismatch']);
    expect(mine[0]!.params).toEqual({ cid: 'CID0001' });
    expect((await listMyActionItems(t.db, ops.actor)).map((i) => i.kind)).toEqual(['customer360.mention']);
  });
  it('a role item for one branch reaches branch staff there, and all-branch roles everywhere', async () => {
    await createActionItem(t.db, { kind: 'customers.branchThing', assigneeRole: 'OPERATIONS', branchId: otherBranch });
    expect((await listMyActionItems(t.db, ops.actor)).map((i) => i.kind)).not.toContain('customers.branchThing');
    await createActionItem(t.db, { kind: 'customers.branchCompliance', assigneeRole: 'COMPLIANCE', branchId: otherBranch });
    expect((await listMyActionItems(t.db, compliance.actor)).map((i) => i.kind)).toContain('customers.branchCompliance');
  });
  it('raises one open item per dedupe key, and a new one after it is done', async () => {
    const first = await createActionItem(t.db, { kind: 'documents.expiry', assigneeRole: 'COMPLIANCE', dedupeKey: 'documents.expiry:d1' });
    expect(first).not.toBeNull();
    expect(await createActionItem(t.db, { kind: 'documents.expiry', assigneeRole: 'COMPLIANCE', dedupeKey: 'documents.expiry:d1' })).toBeNull();
    expect(await completeActionItemsByDedupeKey(t.db, 'documents.expiry:d1')).toBe(1);
    expect(await createActionItem(t.db, { kind: 'documents.expiry', assigneeRole: 'COMPLIANCE', dedupeKey: 'documents.expiry:d1' })).not.toBeNull();
  });
  it('only someone it reaches can mark it done', async () => {
    const item = await createActionItem(t.db, { kind: 'customer360.mention', assigneeStaffId: ops.id });
    expect(await completeActionItem(t.db, compliance.actor, item!.id)).toBe(false);
    expect(await completeActionItem(t.db, ops.actor, item!.id)).toBe(true);
    expect((await listMyActionItems(t.db, ops.actor)).map((i) => i.id)).not.toContain(item!.id);
  });
  it('refuses a kind that is not "<namespace>.<key>" or an href that leaves the app', async () => {
    await expect(createActionItem(t.db, { kind: 'bad', assigneeRole: 'MD' })).rejects.toThrow();
    await expect(createActionItem(t.db, { kind: 'a.b', assigneeRole: 'MD', href: '//evil.example' })).rejects.toThrow();
  });
});

describe('job runs', () => {
  it('records runs and returns the latest one per job', async () => {
    expect(await latestJobRun(t.db, 'audit.verify')).toBeNull();
    await recordJobRun(t.db, { job: 'audit.verify', startedAt: new Date('2026-11-01T00:00:00Z'), ok: true, info: { brokenSeq: null } });
    await recordJobRun(t.db, { job: 'audit.verify', startedAt: new Date('2026-11-02T00:00:00Z'), ok: false, info: { brokenSeq: '5' } });
    const last = await latestJobRun(t.db, 'audit.verify');
    expect(last!.ok).toBe(false);
    expect(last!.info).toEqual({ brokenSeq: '5' });
  });
});
