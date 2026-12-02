// Owner: Stage 4 track B. Lockers per branch (create, rename, switch off when empty); each counter / locker opens to
// the lots in it (lotsAtLocation — the same read the Stage 8 daily close uses).
import { getTranslations } from 'next-intl/server';
import { listLocations, lotsAtLocation, type LotAtLocation } from '@mmgc/custody';
import { listBranches } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { LocationsBrowser } from './locations-browser';

export default async function Page({ searchParams }: { searchParams: Promise<{ open?: string }> }) {
  const user = await requireUser({ permission: 'custody.locations.manage' });
  const t = await getTranslations('lockers');
  const db = getDb();
  const sp = await searchParams;
  const [locations, branches] = await Promise.all([listLocations(db, user.actor), listBranches(db, { activeOnly: true })]);
  const openId = typeof sp.open === 'string' && locations.some((l) => l.id === sp.open) ? sp.open : null;
  const lots: LotAtLocation[] = openId ? await lotsAtLocation(db, user.actor, openId) : [];
  const branchName = Object.fromEntries(branches.map((b) => [b.id, `${b.code} · ${b.name}`]));
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <LocationsBrowser
        locations={locations.map((l) => ({ ...l, branchName: branchName[l.branchId] ?? '—' }))}
        branches={branches.map((b) => ({ id: b.id, label: `${b.code} · ${b.name}` }))}
        openLots={lots}
      />
    </div>
  );
}
