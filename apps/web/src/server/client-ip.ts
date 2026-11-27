/**
 * Client IP from X-Forwarded-For. Each trusted proxy appends the address it saw, so with
 * `trustedHops` proxies in front of us the real client is the entry `trustedHops` from the right.
 * Anything left of that is client-supplied and ignored. With 0 trusted hops the header is ignored.
 */
export function clientIpFromForwardedFor(xff: string | null | undefined, trustedHops: number): string | null {
  if (!xff || !Number.isInteger(trustedHops) || trustedHops < 1) return null;
  const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
  return parts[parts.length - trustedHops] ?? null;
}
