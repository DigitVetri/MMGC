// Owner: Stage 6 track B. /collection/assign — the OH or the collection head moves customers between collectors and the
// pool (DV 6.088, 6.090). History is kept (collection_assignments, append-only).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { assignableCustomers, listCollectors } from '@mmgc/collection';
import { PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { AssignForm } from './assign-form';

export const dynamic = 'force-dynamic';

const chip = 'inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-sm';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function Page({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const user = await requireUser({ anyPermission: ['collection.assign', 'collection.view.own'] });
  const t = await getTranslations('collection.assign');
  const db = getDb();
  const { from: raw } = await searchParams;
  const from = raw === 'POOL' || (raw && UUID.test(raw)) ? raw : undefined;
  const [collectors, rows] = await Promise.all([listCollectors(db, user.actor), assignableCustomers(db, user.actor, { collector: from })]);
  const nameOf = new Map(collectors.map((c) => [c.id, c.name]));
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={<Link href="/collection" className={buttonClass('secondary')}>{t('back')}</Link>} />
      <nav className="flex flex-wrap gap-2" aria-label={t('from')}>
        <Link href="/collection/assign" className={chip} aria-current={from === undefined ? 'page' : undefined}>{t('everyone')}</Link>
        <Link href="/collection/assign?from=POOL" className={chip} aria-current={from === 'POOL' ? 'page' : undefined}>{t('pool')}</Link>
        {collectors.map((c) => <Link key={c.id} href={`/collection/assign?from=${c.id}`} className={chip} aria-current={from === c.id ? 'page' : undefined}>{c.name}</Link>)}
      </nav>
      <AssignForm
        collectors={collectors.map((c) => ({ id: c.id, name: c.name }))}
        rows={rows.map((r) => ({ customerId: r.customerId, name: r.name, cid: r.cid, liveLoans: r.liveLoans, collectorName: r.collectorStaffId ? (nameOf.get(r.collectorStaffId) ?? null) : null }))}
      />
    </div>
  );
}
