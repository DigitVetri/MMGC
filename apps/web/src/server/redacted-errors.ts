import { randomBytes } from 'node:crypto';

/**
 * D2 for errors outside runAction (page / server-component renders, route handlers): logs carry only the error name,
 * the first Postgres-style code in the cause chain and the digest the error page shows the user — never the message,
 * stack, cause text, request path, query or headers (Drizzle messages hold query parameters, i.e. personal data).
 */
export interface ErrorSummary {
  name: string;
  code: string | null;
  digest: string | null;
}

function firstCode(e: unknown): string | null {
  let cur: unknown = e;
  for (let depth = 0; depth < 5 && typeof cur === 'object' && cur !== null; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'string') return code.slice(0, 40);
    cur = (cur as { cause?: unknown }).cause;
  }
  return null;
}

export function errorSummary(e: unknown): ErrorSummary {
  const digest = typeof e === 'object' && e !== null && 'digest' in e ? String((e as { digest: unknown }).digest).slice(0, 64) : null;
  return { name: e instanceof Error ? e.name : typeof e, code: firstCode(e), digest };
}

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
