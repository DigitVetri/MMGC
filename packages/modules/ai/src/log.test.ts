// m8: logging an AI call inside someone else's transaction (a keyed action) never breaks that transaction.
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { aiCalls, eq, sql } from '@mmgc/db';
import { logAiCall } from './log';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

it('a failed log insert inside a transaction is reported and the transaction still commits its own work', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const marker = randomUUID();
    await t.db.transaction(async (tx) => {
      // An actor id that is no staff member: the insert fails (foreign key), as an outage or a constraint would.
      await logAiCall(tx, { purpose: 'ISSUE_EXPLAIN', provider: 'fake', model: 'm', tokensIn: 1, tokensOut: 1, outcome: 'OK', latencyMs: 1, ctx: { actorStaffId: randomUUID() } });
      // The transaction is still usable afterwards.
      await logAiCall(tx, { purpose: 'ISSUE_EXPLAIN', provider: 'fake', model: marker, tokensIn: 1, tokensOut: 1, outcome: 'OK', latencyMs: 1 });
      await tx.execute(sql`select 1`);
    });
    expect(await t.db.select().from(aiCalls).where(eq(aiCalls.model, marker))).toHaveLength(1);
    expect(spy).toHaveBeenCalledWith('[ai] could not log the call', expect.objectContaining({ code: '23503' }));
  } finally { spy.mockRestore(); }
});
