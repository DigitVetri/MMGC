import { randomBytes } from 'node:crypto';
import { errorSummary } from '@mmgc/platform';

export { errorSummary, type ErrorSummary } from '@mmgc/platform';

/**
 * D2 for errors outside runAction (page / server-component renders, route handlers, unhandled rejections): logs carry
 * the error name, the first Postgres-style code in the cause chain, the digest the error page shows the user and the
 * stack *frames* (file:line, enough to find the bug) — never the message, cause text, request path, query or headers
 * (Drizzle messages hold query parameters, i.e. personal data). Our own DomainErrors keep their message: it is plain
 * English we wrote, already shown to the user.
 *
 * Coverage is partial by nature: it covers error objects passed to console.error (what Next and libraries do),
 * onRequestError and unhandled rejections; a library that formats an error into a string itself is not caught.
 */
interface RequestInfo { path: string; method: string; headers: Record<string, string | string[] | undefined> }
interface RequestContext { routerKind: string; routePath: string; routeType: string }

/** Body of instrumentation's onRequestError. The route is the file template (e.g. /customers/[cid]), not the URL. */
export function logRequestError(err: unknown, request: RequestInfo, context: RequestContext): void {
  const s = errorSummary(err);
  const ref = s.digest ?? randomBytes(4).toString('hex').toUpperCase();
  console.error('[request] unexpected error', {
    ...s, ref, method: request.method, route: context.routePath, routeType: context.routeType,
  });
}

const isErrorLike = (a: unknown): boolean =>
  a instanceof Error || (typeof a === 'object' && a !== null && typeof (a as { stack?: unknown }).stack === 'string');

export function redactConsoleArgs(args: readonly unknown[]): unknown[] {
  return args.map((a) => (isErrorLike(a) ? errorSummary(a) : a));
}

const MARK = Symbol.for('mmgc.redactedConsole');

/**
 * Next.js prints render errors itself (console.error(err)) before onRequestError runs. On the server, replace any
 * error object passed to console.error with its summary, so the raw message never reaches the log. Idempotent.
 */
export function installRedactedConsole(): void {
  const current = console.error as typeof console.error & { [MARK]?: true };
  if (current[MARK]) return;
  const wrapped = Object.assign((...args: unknown[]) => current(...redactConsoleArgs(args)), { [MARK]: true as const });
  console.error = wrapped;
}

const REJECTION_MARK = Symbol.for('mmgc.unhandledRejectionLog');

/** Logs unhandled promise rejections in the same redacted form (Node would otherwise print the raw error). Idempotent. */
export function installUnhandledRejectionLog(
  proc: { on(event: 'unhandledRejection', h: (reason: unknown) => void): unknown } = process,
): void {
  const p = proc as typeof proc & { [REJECTION_MARK]?: true };
  if (p[REJECTION_MARK]) return;
  p[REJECTION_MARK] = true;
  proc.on('unhandledRejection', (reason) => console.error('[process] unhandled rejection', errorSummary(reason)));
}
