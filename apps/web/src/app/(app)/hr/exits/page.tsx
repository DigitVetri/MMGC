// Stage 9 · F: /hr/exits — mark an exit (access goes at once) and follow each one's clearance and settlement.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { EXIT_KINDS, todayIST } from '@mmgc/domain';
import { listEmployees, listExits } from '@mmgc/hrms';
import { can } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { MarkExitForm } from '../advances/forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';

export default async function ExitsPage() {
  const user = await requireUser({ anyPermission: ['exits.manage', 'exits.clear', 'exits.pay'] });
  const t = await getTranslations('hr.exits');
  const db = getDb();
  const canMark = can(user.actor, 'exits.manage');
  const [rows, people] = await Promise.all([listExits(db, user.actor), canMark && can(user.actor, 'hr.employees.view') ? listEmployees(db, user.actor) : Promise.resolve([])]);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {canMark && people.length > 0 && (
        <section className={card}>
          <h2 className="font-semibold">{t('mark')}</h2>
          <MarkExitForm people={people.filter((p) => p.status === 'ACTIVE').map((p) => ({ id: p.id, name: `${p.full_name} (${p.code})` }))} kinds={EXIT_KINDS.map((k) => ({ code: k, name: t(k) }))} today={todayIST()} />
        </section>
      )}
      <section className={card}>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted"><th>{t('person')}</th><th>{t('kind')}</th><th>{t('lastDay')}</th><th>{t('status')}</th><th className="text-right">{t('open')}</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-line">
                <td className="py-1">{r.full_name} <span className="text-xs text-muted">{r.code}</span></td><td>{t(r.kind as 'RESIGNATION')}</td><td>{r.last_day}</td><td>{r.status}</td><td className="text-right">{r.open}</td>
                <td className="text-right"><Link className="underline" href={`/hr/exits/${r.id}`}>{t('view')}</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
