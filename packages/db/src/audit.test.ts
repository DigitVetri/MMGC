import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestDb, type TestDb } from './testing';
import { auditLog } from './schema';
import { isRaisedException } from './errors';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

const verify = async () => {
  const r = await t.db.execute(sql`SELECT audit_verify()::text AS broken`);
  return (r.rows[0] as { broken: string | null }).broken;
};

describe('audit_log', () => {
  it('chains each row to the previous one', async () => {
    await t.db.insert(auditLog).values({ action: 'test.a', entityType: 'x', after: { amount: '100' } });
    await t.db.insert(auditLog).values({ action: 'test.b', entityType: 'x' });
    const rows = await t.db.select().from(auditLog).orderBy(auditLog.seq);
    expect(rows[0]!.prevHash).toBeNull();
    expect(rows[1]!.prevHash).toBe(rows[0]!.hash);
    expect(rows[1]!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await verify()).toBeNull();
  });

  it('keeps one chain under concurrent inserts', async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => t.db.insert(auditLog).values({ action: `c.${i}`, entityType: 'x' })),
    );
    expect(await verify()).toBeNull();
  });

  it('rejects UPDATE, DELETE and TRUNCATE', async () => {
    const [row] = await t.db.select().from(auditLog).limit(1);
    await expect(t.db.update(auditLog).set({ action: 'hacked' }).where(eq(auditLog.id, row!.id)))
      .rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(auditLog).where(eq(auditLog.id, row!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.execute(sql`TRUNCATE audit_log`)).rejects.toSatisfy(isRaisedException);
  });

  it('detects tampering done by a superuser who disables the guard', async () => {
    const [first] = await t.db.select().from(auditLog).orderBy(auditLog.seq).limit(1);
    await t.db.execute(sql`ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_change`);
    await t.db.execute(sql`UPDATE audit_log SET action = 'tampered' WHERE id = ${first!.id}`);
    await t.db.execute(sql`ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_change`);
    expect(await verify()).toBe(first!.seq.toString());
  });
});
