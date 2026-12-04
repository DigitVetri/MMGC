// Stage 8 · G: /accounts/reports — trial balance as of a date, and profit and loss for a period (all branches or one).
import { getTranslations } from 'next-intl/server';
import { formatINR, isIsoDate, isUuid, todayIST } from '@mmgc/domain';
import { profitAndLoss, trialBalanceAsOf } from '@mmgc/ledger';
import { listBranches } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const input = 'mt-1 block min-h-11 rounded-md border border-line px-2';
const inr = (p: bigint) => formatINR(p, { paise: 'always' });

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireUser({ permission: 'accounts.reports' });
  const t = await getTranslations('expenses.statements');
  const sp = await searchParams;
  const db = getDb();
  const today = todayIST();
  const asOf = isIsoDate(sp.asOf ?? '') ? sp.asOf! : today;
  const from = isIsoDate(sp.from ?? '') ? sp.from! : `${today.slice(0, 7)}-01`;
  const to = isIsoDate(sp.to ?? '') && sp.to! >= from ? sp.to! : today;
  const branchId = sp.branch && isUuid(sp.branch) ? sp.branch : null;
  const [tb, pl, branches] = await Promise.all([trialBalanceAsOf(db, user.actor, asOf), profitAndLoss(db, user.actor, { from, to, branchId }), listBranches(db, { activeOnly: true })]);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <section className={card}>
        <h2 className="text-base font-semibold">{t('pl')}</h2>
        <form method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="asOf" value={asOf} />
          <label className="text-sm">{t('from')}<input className={input} type="date" name="from" defaultValue={from} required /></label>
          <label className="text-sm">{t('to')}<input className={input} type="date" name="to" defaultValue={to} required /></label>
          <label className="text-sm">{t('branch')}<select className={input} name="branch" defaultValue={branchId ?? ''}><option value="">{t('allBranches')}</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
          <button type="submit" className="min-h-11 rounded-md border border-line px-4 text-sm font-semibold">{t('show')}</button>
        </form>
        <table className="w-full text-sm"><tbody>
          {pl.rows.map((r) => <tr key={r.id} className="border-b border-line"><td className="py-1">{r.name}</td><td className="text-xs text-muted">{t(r.type === 'INCOME' ? 'income' : 'expense')}</td><td className="text-right tabular-nums">{inr(r.amount)}</td></tr>)}
          <tr className="font-semibold"><td className="py-1">{t('totalIncome')}</td><td /><td className="text-right tabular-nums">{inr(pl.incomePaise)}</td></tr>
          <tr className="font-semibold"><td className="py-1">{t('totalExpense')}</td><td /><td className="text-right tabular-nums">{inr(pl.expensePaise)}</td></tr>
          <tr className="font-semibold"><td className="py-1">{t(pl.netPaise >= 0n ? 'profit' : 'loss')}</td><td /><td className="text-right tabular-nums">{inr(pl.netPaise < 0n ? -pl.netPaise : pl.netPaise)}</td></tr>
        </tbody></table>
        <p className="text-xs text-muted">{t('plNote')}</p>
      </section>
      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{t('tb')}</h2>
          <Badge tone={tb.debit === tb.credit ? 'ok' : 'danger'}>{tb.debit === tb.credit ? t('agrees') : t('differs')}</Badge>
        </div>
        <form method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="from" value={from} /><input type="hidden" name="to" value={to} />
          <label className="text-sm">{t('asOf')}<input className={input} type="date" name="asOf" defaultValue={asOf} required /></label>
          <button type="submit" className="min-h-11 rounded-md border border-line px-4 text-sm font-semibold">{t('show')}</button>
        </form>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted"><th>{t('account')}</th><th className="text-right">{t('debit')}</th><th className="text-right">{t('credit')}</th></tr></thead>
          <tbody>
            {tb.rows.map((r) => <tr key={r.id} className="border-b border-line"><td className="py-1">{r.name} <span className="text-xs text-muted">{r.type}</span></td><td className="text-right tabular-nums">{r.debit ? inr(r.debit) : ''}</td><td className="text-right tabular-nums">{r.credit ? inr(r.credit) : ''}</td></tr>)}
            <tr className="font-semibold"><td className="py-1">{t('total')}</td><td className="text-right tabular-nums">{inr(tb.debit)}</td><td className="text-right tabular-nums">{inr(tb.credit)}</td></tr>
          </tbody>
        </table>
      </section>
    </div>
  );
}
