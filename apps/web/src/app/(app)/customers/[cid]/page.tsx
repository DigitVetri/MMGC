// Owner: T4. Customer 360 full page (phones always land here; the list's side panel expands to it).
import { requireUser } from '@/server/session';
import { Customer360 } from './_components/customer-360';

type SP = Promise<{ tab?: string | string[]; before?: string | string[] }>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function CustomerPage({ params, searchParams }: { params: Promise<{ cid: string }>; searchParams: SP }) {
  await requireUser({ permission: 'customers.view' });
  const [{ cid }, sp] = await Promise.all([params, searchParams]);
  const key = decodeURIComponent(cid);
  return <Customer360 idOrCid={key} tab={first(sp.tab)} before={first(sp.before)} mode="page" basePath={`/customers/${encodeURIComponent(key)}`} />;
}
