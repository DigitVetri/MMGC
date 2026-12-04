// Stage 9 · D: /hr/payroll/[month] — each person's line with how it was worked out; the next step for whoever's turn it is.
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { payrollRunDetail } from '@mmgc/hrms';
import { can } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { sql } from '@mmgc/db';
import { AdjustLineForm, CheckPaymentForm, PreparePaymentForm, PrepareRunForm, RunStepForm } from '../forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const inr = (p: string) => formatINR(BigInt(p), { paise: 'always' });

export default async function PayrollMonthPage({ params }: { params: Promise<{ month: string }> }) {
  const { month } = await params;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) notFound();
  const user = await requireUser({ permission: 'payroll.view' });
  const t = await getTranslations('hr.payroll');
  const db = getDb();
  const d = await payrollRunDetail(db, user.actor, month);
  if (!d) {
    return (
      <div className="mx-auto max-w-5xl space-y-4">
        <PageHeader title={`${t('title')} · ${month}`} />
        <p className="text-sm text-muted">{t('notPrepared', { month })}</p>
        {can(user.actor, 'payroll.prepare') && <PrepareRunForm month={month} />}
      </div>
    );
  }
  const { run, lines } = d;
  const me = user.actor.staffId;
  const banks = run.status === 'APPROVED' && !run.paymentPreparedBy && can(user.actor, 'payroll.pay')
    ? ((await db.execute(sql`SELECT id, name FROM ledger_accounts WHERE kind = 'BANK' AND active ORDER BY name`)).rows as { id: string; name: string }[]) : [];
  const total = lines.reduce((s, l) => s + BigInt(l.net), 0n);
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={`${t('title')} · ${month}`} subtitle={`${run.status} · ${lines.length} · ${formatINR(total, { paise: 'always' })}`} />
      <section className={card}>
        {run.status === 'PREPARED' && can(user.actor, 'payroll.prepare') && <PrepareRunForm month={month} label={t('rePrepare')} />}
        {run.status === 'PREPARED' && can(user.actor, 'payroll.review') && run.preparedBy !== me && <RunStepForm step="review" runId={run.id} month={month} />}
        {run.status === 'REVIEWED' && can(user.actor, 'payroll.approve') && run.preparedBy !== me && run.reviewedBy !== me && <RunStepForm step="approve" runId={run.id} month={month} />}
        {run.status === 'APPROVED' && can(user.actor, 'payroll.pay') && (
          <div className="space-y-2">
            <h2 className="font-semibold">{t('payTitle')}</h2>
            {!run.paymentPreparedBy && <PreparePaymentForm runId={run.id} month={month} banks={banks} />}
            {run.paymentPreparedBy && <a className="text-sm underline" href={`/hr/payroll/${month}/bank-list`}>{t('bankList')}</a>}
            {run.paymentPreparedBy && run.paymentPreparedBy !== me && <CheckPaymentForm runId={run.id} month={month} />}
          </div>
        )}
        {run.status === 'PAID' && <p className="text-sm">{t('paid')} {run.paymentRef}</p>}
      </section>
      <section className={card}>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted"><th>{t('person')}</th><th className="text-right">{t('unpaid')}</th><th className="text-right">{t('gross')}</th><th className="text-right">{t('deductions')}</th><th className="text-right">{t('net')}</th><th>{t('explain')}</th></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id} className="border-b border-line align-top">
                <td className="py-1">{l.full_name} <span className="text-xs text-muted">{l.code} · {l.branch}</span></td>
                <td className="text-right">{l.unpaid_units / 2}</td>
                <td className="text-right tabular-nums">{inr(l.gross)}</td><td className="text-right tabular-nums">{inr(l.deductions)}</td><td className="text-right tabular-nums font-medium">{inr(l.net)}</td>
                <td className="text-xs text-muted">
                  {((l.result.explain as string[] | undefined) ?? []).map((x, i) => <div key={i}>{x}</div>)}
                  {run.status === 'PREPARED' && can(user.actor, 'payroll.prepare') && <details><summary className="cursor-pointer">{t('adjust')}</summary><AdjustLineForm lineId={l.id} month={month} /></details>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
