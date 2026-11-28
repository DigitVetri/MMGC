import type { Instrumentation } from 'next';

/**
 * Server start (Node runtime). Production only, not `next dev` (developers need full errors; data is test data):
 * - console.error and unhandled rejections never print an error's message (D2; stack frames are kept);
 * - startup checks: refuse to run as a superuser / table owner (D10), warn when TRUSTED_PROXY_HOPS is 0 in https mode.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NODE_ENV === 'development') return;
  const { installRedactedConsole, installUnhandledRejectionLog } = await import('./server/redacted-errors');
  installRedactedConsole();
  installUnhandledRejectionLog();
  const { runStartupChecks } = await import('./server/startup-checks');
  await runStartupChecks({
    env: process.env,
    dbRoleProblem: async () => {
      const url = process.env.DATABASE_URL;
      if (!url) return null; // the app reports the missing setting itself
      // A one-off connection: server/db.ts is 'server-only', which plain Node (instrumentation) cannot import.
      const [{ dbRoleProblem }, { createDb }] = await Promise.all([import('@mmgc/platform'), import('@mmgc/db')]);
      const { db, pool } = createDb(url, { max: 1 });
      try {
        return await dbRoleProblem(db);
      } finally {
        await pool.end();
      }
    },
    exit: (code) => process.exit(code),
    log: console,
  });
}

/** Page, route-handler and action errors: one redacted line with the digest the error page shows (quote it to IT). */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { logRequestError } = await import('./server/redacted-errors');
  logRequestError(err, request, context);
};
