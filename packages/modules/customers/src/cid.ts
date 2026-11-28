import { counters, eq, sql, type DbOrTx } from '@mmgc/db';
import { formatCid, parseCid } from '@mmgc/domain';

export const CID_COUNTER = 'customer.cid';

/** Next CID from the dedicated counter (row-locked UPDATE … RETURNING). Call inside the registering transaction. */
export async function nextCid(db: DbOrTx): Promise<string> {
  const [r] = await db
    .update(counters)
    .set({ nextValue: sql`${counters.nextValue} + 1` })
    .where(eq(counters.name, CID_COUNTER))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  if (!r) throw new Error('The customer number counter is missing');
  return formatCid(Number(r.issued));
}

/** After importing `cid`, make sure new registrations continue above it (never moves the counter backwards). */
export async function ensureCidCounterAbove(db: DbOrTx, cid: string): Promise<void> {
  const n = parseCid(cid);
  if (n === null) throw new Error(`Not a CID: ${cid}`);
  await db
    .update(counters)
    .set({ nextValue: sql`GREATEST(${counters.nextValue}, ${n + 1})` })
    .where(eq(counters.name, CID_COUNTER));
}
