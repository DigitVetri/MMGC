import 'server-only';
import { randomBytes } from 'node:crypto';
import { permanentRedirect, redirect, unstable_rethrow } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { isInvalidTextRepresentation, type Db, type DbOrTx } from '@mmgc/db';
import {
  DomainError, ValidationError, createActionItem, idempotencyPayloadHash, withIdempotency, type ActionItemInput, type Permission,
} from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
// Stage 5: registers the takeovers hooks (a takeover sale completed at a payout check, a funding delivery received on the
// custody screen) before any action runs — those actions live outside the takeover pages.
import '@mmgc/takeovers';
// Stage 7 · B: registers the pledge hooks (custody receipts of pledged gold, the release gate, the closing hook).
import '@mmgc/funding';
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
const newRef = () => randomBytes(5).toString('hex').toUpperCase().slice(0, 8);

function logUnexpected(e: unknown): string {
  const ref = newRef();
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
export interface ActionGate<P = undefined> {
  permission?: Permission;
  /**
   * N3: slow work the body needs (e.g. converting a photo in the decode sandbox), run after the gate and BEFORE the
   * action transaction opens; the result reaches the body as `ctx.prepared`. Runs again on a replay (keep it read-only,
   * except for idempotent content-addressed storage writes — e.g. a jewel photo keyed by its hash: a replay rewrites the
   * same bytes under the same key and the body is not run again).
   */
  prepare?: (user: CurrentUser) => Promise<P>;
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
const NEVER_STORED: ReadonlySet<Permission> = new Set<Permission>(['kyc.reveal', 'hr.secrets.reveal']);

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
export type ActionBody<T, P = undefined> = (user: CurrentUser, db: DbOrTx, ctx: ActionContext<P, T>) => Promise<ActionResult<T>>;

/**
 * N3: work that must not run while the action transaction is open — after the first audit row it holds the company-wide
 * audit-chain lock (and any row locks) until commit, so S3 puts, AI calls and sandbox work wait until after it.
 *
 * m-d: BEST EFFORT. The task runs in this process right after the commit. If the process stops between the commit and
 * the task (crash, deploy, restart), the task is lost: no action item is raised, and a replay returns the stored result
 * (which may say the work was queued). Use it only for optional work a person can redo (the QR photo, a PDF that can be
 * regenerated), always with a failureItem. Anything that MUST happen (a customer notice, a payment or bank call, a
 * ledger follow-up) goes to an outbox row or a pg-boss job written inside the action transaction instead.
 */
export interface AfterCommitTask<T = unknown> {
  /** Stable name for the log line ('customers.qrPhoto'). */
  name: string;
  /** Runs on the pool after a successful commit (never on a replay, never when the body or the commit failed). */
  run: (db: Db) => Promise<void>;
  /** Raised when `run` fails (the failure reference is added as params.ref), so a person can finish the work by hand. */
  failureItem?: ActionItemInput;
  /**
   * m-c: when `run` fails, corrects what this person is told (the live result returned now). The stored idempotency
   * result was committed before the task ran and is not changed.
   */
  failedResult?: (result: ActionResult<T>) => ActionResult<T>;
}

export interface ActionContext<P, T = unknown> {
  /** What gate.prepare returned (undefined without one). */
  prepared: P;
  /** Queues a task for after the commit. A failing task is logged (task, error name, reference) and never fails the action. */
  afterCommit(task: AfterCommitTask<T>): void;
}

/**
 * Runs queued after-commit tasks one by one; a failure is logged by name + reference and raises its action item.
 * Returns the tasks that failed.
 */
async function runAfterCommit<T>(tasks: AfterCommitTask<T>[]): Promise<AfterCommitTask<T>[]> {
  const failed: AfterCommitTask<T>[] = [];
  for (const task of tasks) {
    try {
      await task.run(getDb());
    } catch (e) {
      failed.push(task);
      const ref = newRef();
      console.error('[action] after-commit task failed', { task: task.name, name: e instanceof Error ? e.name : typeof e, ref });
      if (!task.failureItem) continue;
      try {
        await createActionItem(getDb(), { ...task.failureItem, params: { ...task.failureItem.params, ref } });
      } catch (itemError) {
        console.error('[action] after-commit failure item not raised', { task: task.name, name: itemError instanceof Error ? itemError.name : typeof itemError, ref });
      }
    }
  }
  return failed;
}

/** m-c: what the person is told after failed after-commit tasks (each task's failedResult, in order). */
const afterFailures = <T>(result: ActionResult<T>, failed: AfterCommitTask<T>[]): ActionResult<T> =>
  failed.reduce((r, task) => (task.failedResult ? task.failedResult(r) : r), result);

export async function gatedAction<T = unknown, P = undefined>(gate: ActionGate<P>, fn: ActionBody<T, P>): Promise<ActionState<T>> {
  const { idempotency, prepare, ...auth } = gate;
  return runAction<T>(async () => {
    const user = await requireUser({ ...auth, forAction: true });
    const prepared = (prepare ? await prepare(user) : undefined) as P;
    const tasks: AfterCommitTask<T>[] = [];
    const ctx: ActionContext<P, T> = { prepared, afterCommit: (task) => { tasks.push(task); } };
    if (!idempotency) {
      const r = await fn(user, getDb(), ctx);
      return afterFailures(r, await runAfterCommit(tasks));
    }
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
          return await inActionTransaction(() => fn(user, tx, ctx));
        } catch (e) {
          // A redirect() after the change is the action's result: keep it, so a double-tap redirects instead of running again.
          const target = redirectTarget(e);
          if (target) return { redirect: target };
          throw e;
        }
      },
      { payloadHash: idempotencyPayloadHash(formFields(idempotency.form)) },
    );
    // Committed (a replay never queued anything): now the work that must not hold the transaction's locks.
    const failed = await runAfterCommit(tasks);
    if (isStoredRedirect(result)) {
      const { url, type, status } = result.redirect;
      if (status === 308) permanentRedirect(url, type);
      redirect(url, type);
    }
    return afterFailures(result, failed);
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
