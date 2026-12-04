// Stage 9 · C: /hr/leave — HR credits the year, enters opening balances, and sees everyone's balances.
import { getTranslations } from 'next-intl/server';
import { todayIST } from '@mmgc/domain';
import { teamLeaveBalances } from '@mmgc/hrms';
import { getSetting } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CreditYearForm, OpeningLeaveForm } from './forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';

export default async function HrLeavePage() {
  const user = await requireUser({ permission: 'leave.manage' });
  const t = await getTranslations('hr.leave');
  const db = getDb();
  const [rows, cfg] = await Promise.all([teamLeaveBalances(db, user.actor), getSetting(db, 'hr.leaveTypes')]);
  const types = cfg?.types ?? [];
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('hrTitle')} subtitle={t('hrSubtitle')} />
      {types.length === 0 ? <p className="text-sm text-muted">{t('noTypes')}</p> : (
        <section className={card}>
          <CreditYearForm year={Number(todayIST().slice(0, 4))} />
          <OpeningLeaveForm people={rows.map((r) => ({ id: r.id, name: `${r.name} (${r.code})` }))} types={types.map((x) => ({ code: x.code, name: x.name }))} />
        </section>
      )}
      <section className={card}>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted"><th>{t('person')}</th>{types.map((x) => <th key={x.code} className="text-right">{x.code}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => <tr key={r.id} className="border-b border-line"><td className="py-1">{r.name} <span className="text-xs text-muted">{r.code}</span></td>{types.map((x) => <td key={x.code} className="text-right tabular-nums">{(r.balances[x.code] ?? 0) / 2}</td>)}</tr>)}
          </tbody>
        </table>
      </section>
    </div>
  );
}
