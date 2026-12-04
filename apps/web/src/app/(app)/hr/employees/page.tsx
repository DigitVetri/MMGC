// Stage 9 · A: /hr/employees — everyone's record (no identity numbers), add an employee (HR), self-service changes to decide.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { DEPARTMENTS, todayIST } from '@mmgc/domain';
import { listEmployees, pendingProfileChanges } from '@mmgc/hrms';
import { can, listBranches } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CreateEmployeeForm, DecideChangeForm } from './forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';

export default async function EmployeesPage() {
  const user = await requireUser({ permission: 'hr.employees.view' });
  const t = await getTranslations('hr.employees');
  const db = getDb();
  const manage = can(user.actor, 'hr.employees.manage');
  const [rows, branches, changes] = await Promise.all([listEmployees(db, user.actor), listBranches(db, { activeOnly: true }), manage ? pendingProfileChanges(db, user.actor) : []]);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {manage && changes.length > 0 && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('changes')}</h2>
          <ul className="divide-y divide-line text-sm">
            {changes.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{c.full_name} ({c.code}) · {t(`fields.${c.field}`)} → {c.new_value}</span>
                {c.requested_by !== user.actor.staffId ? <DecideChangeForm requestId={c.id} /> : <Badge tone="warn">{t('notYours')}</Badge>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className={card}>
        {manage && <CreateEmployeeForm branches={branches.map((b) => ({ id: b.id, name: b.name }))} heads={rows.filter((r) => r.status !== 'EXITED').map((r) => ({ id: r.id, name: `${r.full_name} (${r.code})` }))} departments={DEPARTMENTS} today={todayIST()} />}
        <ul className="divide-y divide-line text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <Link className="underline" href={`/hr/employees/${r.code}`}>{r.code} · {r.full_name}</Link>
              <span className="text-xs text-muted">{r.designation} · {r.department} · {r.branch} · {t('joined', { date: r.join_date })}</span>
              <span className="flex gap-1">{!r.login && <Badge tone="neutral">{t('noLogin')}</Badge>}<Badge tone={r.status === 'ACTIVE' ? 'ok' : 'warn'}>{t(`status.${r.status}`)}</Badge></span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
