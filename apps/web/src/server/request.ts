import 'server-only';
import { headers } from 'next/headers';
import { clientIpFromForwardedFor } from './client-ip';

export async function getRequestInfo(): Promise<{ ip: string | null; userAgent: string | null }> {
  const h = await headers();
  const hops = Number.parseInt(process.env.TRUSTED_PROXY_HOPS ?? '0', 10);
  const ip = clientIpFromForwardedFor(h.get('x-forwarded-for'), Number.isNaN(hops) ? 0 : hops);
  return { ip, userAgent: h.get('user-agent') };
}
