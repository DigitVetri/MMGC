import { isSecureMode } from './security-headers';

type Env = Record<string, string | undefined>;

/** I2: in https mode with no trusted proxy hop, every request is "unknown IP" and shares one throttle bucket. */
export function proxyHopsWarning(env: Env): string | null {
  if (!isSecureMode(env)) return null;
  const hops = Number.parseInt(env.TRUSTED_PROXY_HOPS ?? '0', 10);
  if (Number.isInteger(hops) && hops > 0) return null;
  return 'SECURITY WARNING: TRUSTED_PROXY_HOPS is 0 in https mode. Behind a reverse proxy the real client IP is unknown, '
    + 'so sign-in throttling falls back to one shared bucket for everyone and the audit log has no IPs. '
    + 'Set TRUSTED_PROXY_HOPS=1 behind one proxy.';
}

const hopsOf = (env: Env) => {
  const n = Number.parseInt(env.TRUSTED_PROXY_HOPS ?? '0', 10);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

/**
 * Production server start (not `next build`, not `next dev`). Refuses to start (exit 1) when:
 * - APP_ORIGIN is https and no proxy hop is trusted (TRUSTED_PROXY_HOPS < 1): every request would then have no client
 *   IP, the whole company would share the unknown-IP sign-in bucket, and ~30 bad sign-ins could pause everyone's
 *   sign-in. ALLOW_UNKNOWN_CLIENT_IP=true overrides it (browsers really do hit the app directly) with a loud warning;
 * - the database user is a superuser or (a member of) the owner of the app tables (D10), or it cannot be checked.
 */
export async function runStartupChecks(o: {
  env: Env;
  dbRoleProblem: () => Promise<string | null>;
  /** Defaults to process.exit (kept out of instrumentation.ts, which is also compiled for the Edge runtime). */
  exit?: (code: number) => void;
  log: { error: (...a: unknown[]) => void; warn: (...a: unknown[]) => void };
}): Promise<void> {
  if (o.env.NODE_ENV !== 'production' || o.env.NEXT_PHASE === 'phase-production-build') return;
  const exit = o.exit ?? ((code: number) => process.exit(code));
  const refuse = (why: string) => {
    o.log.error(`[startup] REFUSING TO START: ${why}`);
    exit(1);
  };
  const httpsOrigin = /^https:\/\//i.test(o.env.APP_ORIGIN ?? '');
  if (httpsOrigin && hopsOf(o.env) < 1 && o.env.ALLOW_UNKNOWN_CLIENT_IP !== 'true') {
    refuse('APP_ORIGIN is https but TRUSTED_PROXY_HOPS is 0, so no client IP is known and one shared sign-in throttle '
      + 'bucket would cover every user. Set TRUSTED_PROXY_HOPS=1 behind one reverse proxy, or ALLOW_UNKNOWN_CLIENT_IP=true '
      + 'if browsers really reach the app directly.');
    return;
  }
  const hops = proxyHopsWarning(o.env);
  if (hops) o.log.warn(`[startup] ${hops}`);
  let problem: string | null;
  try {
    problem = await o.dbRoleProblem();
  } catch (e) {
    refuse(`could not check the database user (${e instanceof Error ? e.name : typeof e}); is the database up?`);
    return;
  }
  if (problem) refuse(problem);
}
