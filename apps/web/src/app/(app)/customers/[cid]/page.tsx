// Owner: T4. Customer 360 full page (phones always land here; the list's side panel expands to it).
import { requireUser } from '@/server/session';
import { Customer360 } from './_components/customer-360';
import { parseCustomerKey } from './_components/customer-key';

type SP = Promise<{ tab?: string | string[]; before?: string | string[] }>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function CustomerPage({ params, searchParams }: { params: Promise<{ cid: string }>; searchParams: SP }) {
  await requireUser({ permission: 'customers.view' });
  const [{ cid }, sp] = await Promise.all([params, searchParams]);
  // A malformed segment renders the 360's own "not found" (Customer360 validates the key again).
  const key = parseCustomerKey(cid) ?? cid;
  return <Customer360 idOrCid={key} tab={first(sp.tab)} before={first(sp.before)} mode="page" basePath={`/customers/${encodeURIComponent(key)}`} />;
}
