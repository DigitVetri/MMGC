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

/**
 * Production server start (not `next build`, not `next dev`). I3: refuses to run with a database user that is a
 * superuser or (a member of) the owner of the app tables — such a user could switch off the append-only guards.
 * A database that cannot be reached yet is only warned about; /api/health reports it.
 */
export async function runStartupChecks(o: {
  env: Env;
  dbRoleProblem: () => Promise<string | null>;
  /** Defaults to process.exit (kept out of instrumentation.ts, which is also compiled for the Edge runtime). */
  exit?: (code: number) => void;
  log: { error: (...a: unknown[]) => void; warn: (...a: unknown[]) => void };
}): Promise<void> {
  if (o.env.NODE_ENV !== 'production' || o.env.NEXT_PHASE === 'phase-production-build') return;
  const hops = proxyHopsWarning(o.env);
  if (hops) o.log.warn(`[startup] ${hops}`);
  let problem: string | null;
  try {
    problem = await o.dbRoleProblem();
  } catch (e) {
    o.log.warn('[startup] could not check the database user yet', { name: e instanceof Error ? e.name : typeof e });
    return;
  }
  if (problem) {
    o.log.error(`[startup] REFUSING TO START: ${problem}`);
    (o.exit ?? ((code: number) => process.exit(code)))(1);
  }
}
