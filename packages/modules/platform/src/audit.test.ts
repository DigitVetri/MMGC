import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { auditLog } from '@mmgc/db';
import { listAudit, recordAudit, verifyAuditChain } from './audit';
import { makeStaff } from './testing/fixtures';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('audit service', () => {
  it('records bigint values as strings and lists newest first with actor name', async () => {
    const s = await makeStaff(t.db, { roles: ['MD'], name: 'Ravi MD' });
    await recordAudit(t.db, { actorStaffId: s.id, action: 'test.first', entityType: 'thing', entityId: '1', after: { amount: 12345n } });
    await recordAudit(t.db, { actorStaffId: s.id, action: 'test.second', entityType: 'thing', entityId: '1', before: { a: 1 }, after: { a: 2 }, reason: 'fix' });
    const rows = await listAudit(t.db, { entityType: 'thing', entityId: '1' });
    expect(rows.map((r) => r.action)).toEqual(['test.second', 'test.first']);
    expect(rows[1]!.after).toEqual({ amount: '12345' });
    expect(rows[0]!.actorName).toBe('Ravi MD');
    expect(await verifyAuditChain(t.db)).toBeNull();
  });
  it('filters by action prefix and pages with beforeSeq', async () => {
    const all = await listAudit(t.db, { actionPrefix: 'test.' });
    const older = await listAudit(t.db, { actionPrefix: 'test.', beforeSeq: all[0]!.seq });
    expect(older.map((r) => r.action)).toEqual(['test.first']);
  });
  it('masks values again when listing, so an old or hand-written row never shows a secret', async () => {
    await t.db.insert(auditLog).values({
      action: 'test.legacy', entityType: 'legacy', after: { aadharNo: '234123412346', note: 'id 2341 2341 2346', name: 'Kumar' }, reason: 'PAN ABCPE1234F',
    });
    const [row] = await listAudit(t.db, { entityType: 'legacy' });
    expect(row!.after).toEqual({ aadharNo: '***', note: 'id ***', name: 'Kumar' });
    expect(row!.reason).toBe('PAN ***');
  });
});
