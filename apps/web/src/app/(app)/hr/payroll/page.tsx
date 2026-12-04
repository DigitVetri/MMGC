// Stage 9 · D: /hr/payroll — salaries (propose, approve) and the months (prepare, open).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { listEmployees, listPayrollRuns, salariesToApprove } from '@mmgc/hrms';
import { can, getSetting } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { DecideSalaryForm, PrepareRunForm, ProposeSalaryForm } from './forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const inr = (p: string) => formatINR(BigInt(p), { paise: 'always' });

export default async function PayrollPage() {
  const user = await requireUser({ permission: 'payroll.view' });
  const t = await getTranslations('hr.payroll');
  const db = getDb();
  const canPrepare = can(user.actor, 'payroll.prepare');
  const [runs, pending, defs, people] = await Promise.all([
    listPayrollRuns(db, user.actor), salariesToApprove(db, user.actor), getSetting(db, 'payroll.components'), canPrepare ? listEmployees(db, user.actor) : Promise.resolve([]),
  ]);
  const names = new Map((defs?.components ?? []).map((c) => [c.code, c.name]));
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {canPrepare && (
        <section className={card}>
          <h2 className="font-semibold">{t('proposeTitle')}</h2>
          {defs ? <ProposeSalaryForm people={people.filter((p) => p.status !== 'EXITED').map((p) => ({ id: p.id, name: `${p.full_name} (${p.code})` }))} components={defs.components} /> : <p className="text-sm text-muted">{t('noComponents')}</p>}
        </section>
      )}
      {pending.length > 0 && (
        <section className={card}>
          <h2 className="font-semibold">{t('toApprove')}</h2>
          <ul className="space-y-2 text-sm">
            {pending.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
                <span>{s.full_name} <span className="text-xs text-muted">{s.code}</span> · {t('from')} {s.effective_from} · {Object.entries(s.components).map(([k, v]) => `${names.get(k) ?? k} ${inr(v)}`).join(', ')} · <span className="text-muted">{s.note}</span></span>
                {can(user.actor, 'payroll.approve') && s.proposed_by !== user.actor.staffId && <DecideSalaryForm structureId={s.id} />}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className={card}>
        <div className="flex flex-wrap items-end justify-between gap-2"><h2 className="font-semibold">{t('runs')}</h2>{canPrepare && <PrepareRunForm />}</div>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted"><th>{t('month')}</th><th>{t('status')}</th><th className="text-right">{t('lines')}</th><th className="text-right">{t('net')}</th><th /></tr></thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id} className="border-b border-line">
                <td className="py-1">{r.month}</td><td>{r.status}</td><td className="text-right">{r.lines}</td><td className="text-right tabular-nums">{inr(r.net)}</td>
                <td className="text-right"><Link className="underline" href={`/hr/payroll/${r.month}`}>{t('open')}</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
