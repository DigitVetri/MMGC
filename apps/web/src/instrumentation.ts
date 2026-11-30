import type { Instrumentation } from 'next';

/**
 * Server start (Node runtime). Production only, not `next dev` (developers need full errors; data is test data):
 * - console.error and unhandled rejections never print an error's message (D2; stack frames are kept);
 * - startup checks: refuse to run as a superuser / table owner (D10), warn when TRUSTED_PROXY_HOPS is 0 in https mode,
 *   refuse to run without a UIDAI certificate unless ALLOW_NO_AADHAAR_CERT=true (I8).
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NODE_ENV === 'development') return;
  const { installRedactedConsole, installUnhandledRejectionLog } = await import('./server/redacted-errors');
  installRedactedConsole();
  installUnhandledRejectionLog();
  const { runStartupChecks } = await import('./server/startup-checks');
  const certificateCount = (await import('@mmgc/kyc')).uidaiCertificates().length;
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
    // I8: production needs a readable UIDAI certificate (ALLOW_NO_AADHAAR_CERT=true overrides it, loudly).
    aadhaarCertificates: () => certificateCount,
    noCertificateAlert: async (missing) => {
      const url = process.env.DATABASE_URL;
      if (!url) return;
      const [{ completeActionItemsByDedupeKey, createActionItem }, { createDb }] = await Promise.all([import('@mmgc/platform'), import('@mmgc/db')]);
      const { db, pool } = createDb(url, { max: 1 });
      try {
        if (missing) {
          await createActionItem(db, {
            kind: 'security.noAadhaarCertificate', assigneeRole: 'MD', href: '/admin/settings', dedupeKey: 'security.noAadhaarCertificate',
          });
        } else {
          await completeActionItemsByDedupeKey(db, 'security.noAadhaarCertificate');
        }
      } finally {
        await pool.end();
      }
    },
    log: console,
  });
}

/** Page, route-handler and action errors: one redacted line with the digest the error page shows (quote it to IT). */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { logRequestError } = await import('./server/redacted-errors');
  logRequestError(err, request, context);
};
