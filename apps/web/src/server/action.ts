import 'server-only';
import { randomBytes } from 'node:crypto';
import { permanentRedirect, redirect, unstable_rethrow } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { isInvalidTextRepresentation, type DbOrTx } from '@mmgc/db';
import { DomainError, ValidationError, idempotencyPayloadHash, withIdempotency, type Permission } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
import { getDb, inActionTransaction } from './db';
import { redirectTarget, type RedirectTarget } from './redirect-target';
import { requireUser, type CurrentUser } from './session';

type ActionResult<T> = { message?: string; data?: T } | void;

/** First Postgres-style code in the cause chain (depth-limited). */
function errorCode(e: unknown): string | undefined {
  let cur: unknown = e;
  for (let depth = 0; depth < 5 && typeof cur === 'object' && cur !== null; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * D2: server logs carry only the error name, code and a correlation reference — never the message, stack or cause
 * (Drizzle messages contain query parameters, i.e. personal data). The reference is shown to the user to quote to IT.
 */
function logUnexpected(e: unknown): string {
  const ref = randomBytes(5).toString('hex').toUpperCase().slice(0, 8);
  const name = e instanceof Error ? e.name : typeof e;
  console.error('[action] unexpected error', { name, code: errorCode(e) ?? null, ref });
  return ref;
}

/** Runs a mutation and turns known errors into form state. Redirects pass through. */
export async function runAction<T = unknown>(fn: () => Promise<ActionResult<T>>): Promise<ActionState<T>> {
  try {
    const r = await fn();
    return { status: 'ok', ...(r ?? {}) };
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof ValidationError) return { status: 'error', message: e.message, fieldErrors: e.fieldErrors };
    if (e instanceof DomainError) return { status: 'error', message: e.message };
    // A value that does not fit its column (e.g. a tampered id that is not a uuid) is the caller's input, not a crash.
    if (isInvalidTextRepresentation(e)) return { status: 'error', message: (await getTranslations('common'))('invalidInput') };
    const ref = logUnexpected(e);
    const t = await getTranslations('common');
    return { status: 'error', message: t('unexpectedErrorRef', { ref }) };
  }
}

/**
 * The standard server action: checks the signed-in user (and permission) inside runAction, so a gate
 * failure is shown as form state instead of crashing the page. Redirects (sign in, pending steps) pass through.
 */
export interface ActionGate {
  permission?: Permission;
  allowPending?: boolean;
  /**
   * D3: every mutating form action passes its FormData and a stable action name ('staff.create'). The form's hidden
   * idempotencyKey (added by useFormAction) makes a double-tap or retry return the first result instead of running twice;
   * the key is bound to the submitted values (same key + different values is refused).
   * `false` = deliberately no idempotency storage. REQUIRED for reveal actions (kyc.reveal): their result is a secret and
   * must never be persisted, not even masked. gatedAction refuses idempotency for the kyc.reveal permission.
   * I6: with a key, the body runs inside the transaction the key is stored in, and receives it as `db`: every write must
   * go through that `db` (getDb() throws there), so the change and its key commit together or not at all.
   */
  idempotency?: { form: FormData; action: string } | false;
}

/** Permissions whose actions return a secret: their results must never reach idempotency storage. */
const NEVER_STORED: ReadonlySet<Permission> = new Set<Permission>(['kyc.reveal']);

/** What a body that ended in redirect() leaves in idempotency storage, so a replay redirects to the same place. */
interface StoredRedirect {
  redirect: RedirectTarget;
}
const isStoredRedirect = (r: unknown): r is StoredRedirect => {
  const t = (r as { redirect?: Partial<RedirectTarget> } | null | undefined)?.redirect;
  return typeof t === 'object' && t !== null && typeof t.url === 'string' && (t.type === 'push' || t.type === 'replace');
};

/** Form fields as name/value pairs for the payload hash: files as a descriptor, Next's internal $ACTION_ fields skipped. */
function formFields(fd: FormData): [string, string][] {
  const out: [string, string][] = [];
  for (const [name, v] of fd.entries()) {
    if (name.startsWith('$ACTION')) continue;
    out.push([name, typeof v === 'string' ? v : `file:${v.name}:${v.size}:${v.type}`]);
  }
  return out;
}

/**
 * The body of a server action. `db` is the database to use: for an idempotent action it is the transaction the
 * idempotency key commits in (I6); otherwise the pool.
 */
export type ActionBody<T> = (user: CurrentUser, db: DbOrTx) => Promise<ActionResult<T>>;

export async function gatedAction<T = unknown>(gate: ActionGate, fn: ActionBody<T>): Promise<ActionState<T>> {
  const { idempotency, ...auth } = gate;
  return runAction<T>(async () => {
    const user = await requireUser({ ...auth, forAction: true });
    if (!idempotency) return fn(user, getDb());
    if (auth.permission && NEVER_STORED.has(auth.permission)) {
      throw new Error(`${auth.permission} actions must use idempotency: false (their result is a secret)`);
    }
    const key = idempotency.form.get(IDEMPOTENCY_FIELD);
    if (typeof key !== 'string' || key === '') throw new ValidationError('The form could not be read. Reload the page and try again.');
    const result = await withIdempotency<ActionResult<T> | StoredRedirect>(
      getDb(),
      user.actor,
      key,
      idempotency.action,
      async (tx) => {
        try {
          return await inActionTransaction(() => fn(user, tx));
        } catch (e) {
          // A redirect() after the change is the action's result: keep it, so a double-tap redirects instead of running again.
          const target = redirectTarget(e);
          if (target) return { redirect: target };
          throw e;
        }
      },
      { payloadHash: idempotencyPayloadHash(formFields(idempotency.form)) },
    );
    if (isStoredRedirect(result)) {
      const { url, type, status } = result.redirect;
      if (status === 308) permanentRedirect(url, type);
      redirect(url, type);
    }
    return result;
  });
}

export const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === 'string' ? v : '';
};
export const strs = (fd: FormData, k: string) => fd.getAll(k).filter((v): v is string => typeof v === 'string');
export const bool = (fd: FormData, k: string) => fd.get(k) === 'on' || fd.get(k) === 'true';

/** An optional whole number from a hidden field (e.g. the version an editor was showing); undefined when absent. */
export function int(fd: FormData, k: string): number | undefined {
  const v = str(fd, k);
  if (v === '') return undefined;
  if (!/^\d{1,9}$/.test(v)) throw new ValidationError('The form could not be read. Reload the page and try again.');
  return Number(v);
}

export function json(fd: FormData, k: string): unknown {
  try {
    return JSON.parse(str(fd, k));
  } catch {
    throw new ValidationError('The form could not be read. Reload the page and try again.');
  }
}
