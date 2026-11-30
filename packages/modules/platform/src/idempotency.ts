import { and, eq, idempotencyKeys, sql, type DbOrTx, type Tx } from '@mmgc/db';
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
 * D3: runs `fn` at most once per (actor, key), ATOMICALLY with its result (I6, the foundation for money actions):
 * `fn` gets the transaction this opens and must do every database write through it (services take DbOrTx; their own
 * db.transaction(...) becomes a savepoint inside it). The completed key and result are inserted in that same
 * transaction, so a crash can never leave a committed change without its key (the retry would run it twice) nor a key
 * without its change. Commit = change + key; rollback = neither, and the person can retry with the same key.
 *
 * - A repeat after the commit returns the first result as stored — JSON with bigint as string, denylisted keys masked and
 *   Aadhaar/PAN numbers scrubbed (toAuditJson). `fn` never runs again.
 * - A repeat while the first call is still running gets a ConflictError at once (a per-key advisory lock held for the
 *   transaction), never a second run.
 * - With `payloadHash`, the same key sent with different values is refused (ConflictError).
 * - `result_hash` is the sha256 of the stored (masked) JSON, never of the raw result.
 * - `db` may itself be a transaction (withIdempotency(tx, …)): the key then commits or rolls back with the caller's.
 * - Writes that must survive a refusal (e.g. an audit row for a refused attempt) cannot live in `fn`: they roll back with
 *   it. Return the refusal as a result instead (as registration does with duplicates), or write them before calling.
 * - Non-database side effects in `fn` (S3, AI calls) are not rolled back; make them safe to repeat or clean them up.
 * Never wrap an action whose result is a revealed secret (kyc.reveal): it must not be stored at all (see gatedAction).
 * Audit rows written in `fn` stay READ COMMITTED (this transaction uses the default isolation).
 */
export async function withIdempotency<T>(
  db: DbOrTx,
  actor: Actor,
  key: string,
  action: string,
  fn: (tx: Tx) => Promise<T>,
  opts: IdempotencyOptions = {},
): Promise<T> {
  if (!isIdempotencyKey(key)) throw new ValidationError('The form could not be read. Reload the page and try again.');
  const payloadHash = opts.payloadHash ?? null;
  return db.transaction(async (tx) => {
    // One run per key at a time: a second request with the same key while this one runs is refused, not queued.
    const lock = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtext(${actor.staffId}), hashtext(${key})) as locked`,
    );
    if (!lock.rows[0]?.locked) throw new ConflictError('This is still being saved. Wait a moment, then reload the page.');
    const [row] = await tx
      .select()
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.staffId, actor.staffId), eq(idempotencyKeys.key, key)));
    if (row) {
      if (row.action !== action) throw new ConflictError('The form could not be read. Reload the page and try again.');
      if (row.payloadHash !== null && payloadHash !== null && row.payloadHash !== payloadHash) {
        throw new ConflictError('This form was already submitted with different values. Reload and try again.');
      }
      if (row.completedAt === null) throw new ConflictError('This is still being saved. Wait a moment, then reload the page.');
      return (row.result ?? undefined) as T;
    }
    const result = await fn(tx);
    const stored = result === undefined ? null : toAuditJson(result);
    await tx.insert(idempotencyKeys).values({
      staffId: actor.staffId, key, action, payloadHash, result: stored, resultHash: sha256Hex(JSON.stringify(stored)), completedAt: sql`now()`,
    });
    return result;
  });
}
