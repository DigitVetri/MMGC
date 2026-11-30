import { afterAll, beforeAll, expect, it } from 'vitest';
import { actionItems, and, auditLog, desc, eq, isNull, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { latestJobRun, recordAudit } from '@mmgc/platform';
import { AUDIT_VERIFY_JOB, runAuditVerify } from './audit-verify';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

it('records an ok run with the latest seq and hash when the chain is intact', async () => {
  await recordAudit(t.db, { actorStaffId: null, action: 'test.one', entityType: 'x' });
  await recordAudit(t.db, { actorStaffId: null, action: 'test.two', entityType: 'x' });
  const r = await runAuditVerify(t.db);
  const [last] = await t.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
  expect(r).toEqual({ ok: true, brokenSeq: null, lastSeq: last!.seq.toString(), lastHash: last!.hash });
  const run = await latestJobRun(t.db, AUDIT_VERIFY_JOB);
  expect(run).toMatchObject({ job: 'audit.verify', ok: true, info: { brokenSeq: null, lastSeq: last!.seq.toString(), lastHash: last!.hash } });
  expect(await t.db.select().from(actionItems).where(eq(actionItems.kind, 'security.auditChainBroken'))).toHaveLength(0);
});

it('records a failed run and alerts MD and IT Admin once when a row was altered', async () => {
  const [first] = await t.db.select().from(auditLog).orderBy(auditLog.seq).limit(1);
  await t.db.execute(sql`ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_change`);
  try {
    await t.db.execute(sql`UPDATE audit_log SET action = 'tampered' WHERE id = ${first!.id}`);
  } finally {
    await t.db.execute(sql`ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_change`);
  }
  const r = await runAuditVerify(t.db);
  expect(r).toMatchObject({ ok: false, brokenSeq: first!.seq.toString() });
  await runAuditVerify(t.db); // the next night: still one open alert per role
  expect((await latestJobRun(t.db, AUDIT_VERIFY_JOB))!.ok).toBe(false);
  const items = await t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'security.auditChainBroken'), isNull(actionItems.doneAt)));
  expect(items.map((i) => i.assigneeRole).sort()).toEqual(['IT_ADMIN', 'MD']);
  for (const i of items) expect(i).toMatchObject({ href: '/admin/audit', params: { seq: first!.seq.toString() } });
});
