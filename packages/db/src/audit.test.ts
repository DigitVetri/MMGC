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

  it('ignores app-supplied seq, prevHash, hash and at', async () => {
    const f = await createTestDb();
    try {
      const forged = new Date('2001-01-01T00:00:00Z');
      await f.db.insert(auditLog).values({ action: 'f.a', entityType: 'x' });
      await f.db.insert(auditLog).values({
        action: 'f.b', entityType: 'x', seq: 999n, prevHash: 'forged', hash: 'forged', at: forged,
      });
      const rows = await f.db.select().from(auditLog).orderBy(auditLog.seq);
      expect(rows[1]!.seq).not.toBe(999n);
      expect(rows[1]!.prevHash).toBe(rows[0]!.hash);
      expect(rows[1]!.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(rows[1]!.at.getTime()).toBeGreaterThan(forged.getTime());
      expect(rows[1]!.at.getTime()).toBeGreaterThanOrEqual(rows[0]!.at.getTime());
      const r = await f.db.execute(sql`SELECT audit_verify()::text AS broken`);
      expect((r.rows[0] as { broken: string | null }).broken).toBeNull();
    } finally {
      await f.drop();
    }
  });

  it('detects tampering with ip', async () => {
    const f = await createTestDb();
    try {
      await f.db.insert(auditLog).values({ action: 'ip.a', entityType: 'x', ip: '10.0.0.1' });
      const [row] = await f.db.select().from(auditLog).limit(1);
      await f.db.execute(sql`ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_change`);
      try {
        await f.db.execute(sql`UPDATE audit_log SET ip = '6.6.6.6' WHERE id = ${row!.id}`);
      } finally {
        await f.db.execute(sql`ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_change`);
      }
      const r = await f.db.execute(sql`SELECT audit_verify()::text AS broken`);
      expect((r.rows[0] as { broken: string | null }).broken).toBe(row!.seq.toString());
    } finally {
      await f.drop();
    }
  });

  it('detects deletion of a middle row', async () => {
    const f = await createTestDb();
    try {
      for (const a of ['d.1', 'd.2', 'd.3']) await f.db.insert(auditLog).values({ action: a, entityType: 'x' });
      const rows = await f.db.select().from(auditLog).orderBy(auditLog.seq);
      await f.db.execute(sql`ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_change`);
      try {
        await f.db.execute(sql`DELETE FROM audit_log WHERE id = ${rows[1]!.id}`);
      } finally {
        await f.db.execute(sql`ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_change`);
      }
      const r = await f.db.execute(sql`SELECT audit_verify()::text AS broken`);
      expect((r.rows[0] as { broken: string | null }).broken).toBe(rows[2]!.seq.toString());
    } finally {
      await f.drop();
    }
  });

  it('rejects inserts inside a REPEATABLE READ transaction', async () => {
    await expect(
      t.db.transaction(
        async (tx) => { await tx.insert(auditLog).values({ action: 'rr', entityType: 'x' }); },
        { isolationLevel: 'repeatable read' },
      ),
    ).rejects.toSatisfy(isRaisedException);
  });

  it('hashes unambiguously: boundary shifts and NULL vs empty string differ', async () => {
    const f = await createTestDb();
    try {
      await f.db.insert(auditLog).values({ action: 'a|b', entityType: 'c' });
      await f.db.insert(auditLog).values({ action: 'a', entityType: 'b|c' });
      const r = await f.db.execute(sql`
        SELECT audit_row_digest(NULL, '2020-01-01T00:00:00Z'::timestamptz, NULL, 'a|b', 'c', NULL, NULL, NULL, NULL, NULL) AS h1,
               audit_row_digest(NULL, '2020-01-01T00:00:00Z'::timestamptz, NULL, 'a', 'b|c', NULL, NULL, NULL, NULL, NULL) AS h2,
               audit_row_digest(NULL, '2020-01-01T00:00:00Z'::timestamptz, NULL, 'a', 'c', NULL, NULL, NULL, NULL, NULL) AS h3,
               audit_row_digest(NULL, '2020-01-01T00:00:00Z'::timestamptz, NULL, 'a', 'c', '', NULL, NULL, NULL, NULL) AS h4`);
      const { h1, h2, h3, h4 } = r.rows[0] as Record<string, string>;
      expect(h1).not.toBe(h2);
      expect(h3).not.toBe(h4);
      const v = await f.db.execute(sql`SELECT audit_verify()::text AS broken`);
      expect((v.rows[0] as { broken: string | null }).broken).toBeNull();
    } finally {
      await f.drop();
    }
  });
});
