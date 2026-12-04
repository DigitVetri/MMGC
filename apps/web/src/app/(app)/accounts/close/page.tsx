// Stage 8 · C: /accounts/close — each branch's recent days and their state; prepare a day.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { todayIST } from '@mmgc/domain';
import { listDayCloses } from '@mmgc/ledger';
import { can, listBranches } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { PrepareCloseForm } from './forms';

export const dynamic = 'force-dynamic';
const TONE = { PREPARED: 'warn', ACCOUNTS_SIGNED: 'navy', LOCKED: 'ok', REOPENED: 'danger' } as const;

export default async function ClosePage() {
  const user = await requireUser({ permission: 'close.view' });
  const t = await getTranslations('close');
  const db = getDb();
  const rows = await listDayCloses(db, user.actor);
  const branches = can(user.actor, 'close.count') ? (await listBranches(db, { activeOnly: true })).map((b) => ({ id: b.id, name: b.name })) : [];
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {branches.length > 0 && <section className="rounded-xl border border-line bg-surface p-4"><PrepareCloseForm branches={branches} today={todayIST()} /></section>}
      {rows.length === 0 && <p className="text-sm text-muted">{t('none')}</p>}
      <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
            <Link className="font-medium underline" href={`/accounts/close/${r.id}`}>{r.business_date} · {r.branch_name}</Link>
            <Badge tone={TONE[r.status]}>{t(`status.${r.status}`)}</Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}
