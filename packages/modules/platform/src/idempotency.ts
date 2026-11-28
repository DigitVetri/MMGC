import { and, eq, idempotencyKeys, isNull, sql, type Db } from '@mmgc/db';
import { toAuditJson } from './audit';
import { sha256Hex } from './crypto';
import { ConflictError, ValidationError } from './errors';
import type { Actor } from './permissions';

/** Name of the hidden form field useFormAction adds to every submit. */
export const IDEMPOTENCY_KEY_FIELD = 'idempotencyKey';

const KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
export const isIdempotencyKey = (v: unknown): v is string => typeof v === 'string' && KEY_RE.test(v);

const jsonText = (v: unknown) => JSON.stringify(v === undefined ? null : v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));

/**
 * D3: runs `fn` at most once per (actor, key). A repeat returns the first result as stored — JSON with bigint as
 * string and denylisted keys masked (toAuditJson). If `fn` throws, the key is released so the person can retry.
 * A repeat while the first call is still running gets a ConflictError (never a second run).
 * `fn` runs outside any transaction opened here; services keep their own transactions (audit stays READ COMMITTED).
 */
export async function withIdempotency<T>(db: Db, actor: Actor, key: string, action: string, fn: () => Promise<T>): Promise<T> {
  if (!isIdempotencyKey(key)) throw new ValidationError('The form could not be read. Reload the page and try again.');
  const claimed = await db
    .insert(idempotencyKeys)
    .values({ staffId: actor.staffId, key, action })
    .onConflictDoNothing()
    .returning({ key: idempotencyKeys.key });
  if (claimed.length === 0) {
    const [row] = await db
      .select()
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.staffId, actor.staffId), eq(idempotencyKeys.key, key)));
    if (!row) throw new ConflictError('This was just submitted. Reload the page to see the result.');
    if (row.action !== action) throw new ConflictError('The form could not be read. Reload the page and try again.');
    if (row.completedAt === null) throw new ConflictError('This is still being saved. Wait a moment, then reload the page.');
    return (row.result ?? undefined) as T;
  }
  let result: T;
  try {
    result = await fn();
  } catch (e) {
    await db
      .delete(idempotencyKeys)
      .where(and(eq(idempotencyKeys.staffId, actor.staffId), eq(idempotencyKeys.key, key), isNull(idempotencyKeys.completedAt)));
    throw e;
  }
  await db
    .update(idempotencyKeys)
    .set({ result: result === undefined ? null : toAuditJson(result), resultHash: sha256Hex(jsonText(result)), completedAt: sql`now()` })
    .where(and(eq(idempotencyKeys.staffId, actor.staffId), eq(idempotencyKeys.key, key)));
  return result;
}
