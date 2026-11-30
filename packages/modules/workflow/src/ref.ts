// Implemented by the 3a contracts task.
import { counters, eq, sql, type DbOrTx } from '@mmgc/db';

export const REQUEST_REF_COUNTER = 'request.ref';

export const formatRequestRef = (n: number): string => {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('Request number must be a positive whole number');
  return `REQ${String(n).padStart(6, '0')}`;
};

/** Next request reference (REQ000001) from the seeded `request.ref` counter. Call inside the raising transaction. */
export async function nextRequestRef(db: DbOrTx): Promise<string> {
  const [r] = await db
    .update(counters)
    .set({ nextValue: sql`${counters.nextValue} + 1` })
    .where(eq(counters.name, REQUEST_REF_COUNTER))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  if (!r) throw new Error('The request number counter is missing');
  return formatRequestRef(Number(r.issued));
}
