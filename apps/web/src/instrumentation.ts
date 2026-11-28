import type { Instrumentation } from 'next';

/**
 * Server start: from here on console.error never prints an error's message or stack (D2). Not in `next dev`, where
 * developers need stack traces and the data is test data.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NODE_ENV === 'development') return;
  const { installRedactedConsole } = await import('./server/redacted-errors');
  installRedactedConsole();
}

/** Page, route-handler and action errors: one redacted line with the digest the error page shows (quote it to IT). */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { logRequestError } = await import('./server/redacted-errors');
  logRequestError(err, request, context);
};
