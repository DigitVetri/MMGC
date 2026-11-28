import { and, eq, idempotencyKeys, isNull, sql, type Db } from '@mmgc/db';
import { toAuditJson } from './audit';
import { keyedHash, sha256Hex } from './crypto';
import { ConflictError, ValidationError } from './errors';
import type { Actor } from './permissions';

/** Name of the hidden form field useFormAction adds to every submit. */
export const IDEMPOTENCY_KEY_FIELD = 'idempotencyKey';

const KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
export const isIdempotencyKey = (v: unknown): v is string => typeof v === 'string' && KEY_RE.test(v);

/**
 * Keyed fingerprint of the submitted form fields (name/value pairs, e.g. `[...formData]` with files as a descriptor),
 * without the idempotency key itself. Field order across names does not matter; repeated values keep their order.
 * HMAC (not a plain hash), because a form's values are personal data and a plain hash of a short value can be guessed.
 */
export function idempotencyPayloadHash(fields: Iterable<readonly [string, string]>): string {
  const pairs = [...fields].filter(([name]) => name !== IDEMPOTENCY_KEY_FIELD);
  const sorted = pairs.map((p, i) => [p, i] as const).sort(([a, ia], [b, ib]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : ia - ib));
  return keyedHash('idempotency.payload', JSON.stringify(sorted.map(([p]) => [p[0], p[1]])));
}

export interface IdempotencyOptions {
  /** idempotencyPayloadHash of the submitted values. A repeat with the same key but a different hash is refused. */
  payloadHash?: string;
}

/**
 * D3: runs `fn` at most once per (actor, key). A repeat returns the first result as stored — JSON with bigint as
 * string, denylisted keys masked and Aadhaar/PAN numbers scrubbed (toAuditJson). If `fn` throws, the key is released so
 * the person can retry. A repeat while the first call is still running gets a ConflictError (never a second run).
 * With `payloadHash`, the same key sent with different values is refused (ConflictError).
 * `result_hash` is the sha256 of the stored (masked) JSON, never of the raw result.
 * Never wrap an action whose result is a revealed secret (kyc.reveal): it must not be stored at all (see gatedAction).
 * `fn` runs outside any transaction opened here; services keep their own transactions (audit stays READ COMMITTED).
 */
export async function withIdempotency<T>(
  db: Db,
  actor: Actor,
  key: string,
  action: string,
  fn: () => Promise<T>,
  opts: IdempotencyOptions = {},
): Promise<T> {
  if (!isIdempotencyKey(key)) throw new ValidationError('The form could not be read. Reload the page and try again.');
  const payloadHash = opts.payloadHash ?? null;
  const claimed = await db
    .insert(idempotencyKeys)
    .values({ staffId: actor.staffId, key, action, payloadHash })
    .onConflictDoNothing()
    .returning({ key: idempotencyKeys.key });
  if (claimed.length === 0) {
    const [row] = await db
      .select()
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.staffId, actor.staffId), eq(idempotencyKeys.key, key)));
    if (!row) throw new ConflictError('This was just submitted. Reload the page to see the result.');
    if (row.action !== action) throw new ConflictError('The form could not be read. Reload the page and try again.');
    if (row.payloadHash !== null && payloadHash !== null && row.payloadHash !== payloadHash) {
      throw new ConflictError('This form was already submitted with different values. Reload and try again.');
    }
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
  const stored = result === undefined ? null : toAuditJson(result);
  await db
    .update(idempotencyKeys)
    .set({ result: stored, resultHash: sha256Hex(JSON.stringify(stored)), completedAt: sql`now()` })
    .where(and(eq(idempotencyKeys.staffId, actor.staffId), eq(idempotencyKeys.key, key)));
  return result;
}
