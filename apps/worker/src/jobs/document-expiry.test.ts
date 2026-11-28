import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { actionItems, customers, documents, eq, systemJobRuns } from '@mmgc/db';
import { makeStaff } from '@mmgc/platform/testing';
import { runDocumentExpiryJob } from './document-expiry';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

it('raises expiry alerts for the IST business date and records the run', async () => {
  const s = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  const [c] = await t.db.insert(customers).values({ cid: 'CID0042', branchId: s.actor.branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning();
  await t.db.insert(documents).values({
    customerId: c!.id, type: 'PASSPORT', category: 'IDENTITY', s3Key: 'vault/x/1.jpg', sha256: 'a'.repeat(64), mime: 'image/jpeg', sizeBytes: 3,
    uploadedBy: s.id, expiryDate: '2026-12-28',
  });
  // 2026-11-27 20:00 UTC is already 28 Nov in India: 28 Dec is exactly 30 days away.
  expect(await runDocumentExpiryJob(t.db, new Date('2026-11-27T20:00:00Z'))).toEqual({ raised: 1, today: '2026-11-28' });
  expect(await runDocumentExpiryJob(t.db, new Date('2026-11-28T20:00:00Z'))).toEqual({ raised: 0, today: '2026-11-29' });
  expect(await t.db.select().from(actionItems).where(eq(actionItems.kind, 'documents.expiry'))).toHaveLength(1);
  const runs = await t.db.select().from(systemJobRuns).where(eq(systemJobRuns.job, 'documents.expiry'));
  expect(runs.map((r) => r.ok)).toEqual([true, true]);
});
