import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { can, listStaff } from '@mmgc/platform';
import { Card, CardHeader, EmptyState, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  const user = await requireUser();
  const t = await getTranslations();
  const rawQ = (await searchParams).q;
  const q = ((Array.isArray(rawQ) ? rawQ[0] : rawQ) ?? '').trim();
  if (q.length < 2) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <PageHeader title={t('search.title')} />
        <EmptyState title={t('search.typeMore')} />
      </div>
    );
  }
  const staff = can(user.roles, 'search.staff') ? (await listStaff(getDb(), { q, includeInactive: true })).slice(0, 20) : [];
  const canOpen = can(user.roles, 'admin.staff.manage');
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t('search.title')} subtitle={t('search.resultsFor', { q })} />
      {staff.length === 0 ? (
        <EmptyState title={t('search.noResults')} />
      ) : (
        <Card>
          <CardHeader title={t('search.staffGroup')} />
          <ul className="divide-y divide-line">
            {staff.map((s) => {
              const body = (
                <>
                  <span className="font-medium">{s.name}</span>
                  <span className="text-sm tabular-nums text-muted"> · {s.mobile} · {s.roles.map((r) => t(`roles.${r}`)).join(', ')}</span>
                </>
              );
              return (
                <li key={s.id}>
                  {canOpen ? (
                    <Link href={`/admin/staff?open=${s.id}`} className="block px-4 py-3 hover:bg-sunken">{body}</Link>
                  ) : (
                    <p className="px-4 py-3">{body}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}
