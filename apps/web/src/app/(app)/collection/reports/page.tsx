// Owner: Stage 6 track F. /collection/reports — overdue ageing (each unpaid month in its own age group, filters) and collector
// performance (weekly / monthly; targets). A collector sees their own; MD / OH / the collection head see all. Excel export.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { AGEING_BUCKETS, LOAN_TYPES, addDays, formatINR, todayIST } from '@mmgc/domain';
import { allCollectors, collectorPerformance, isCollectionHead, overdueAgeing, riskSettings } from '@mmgc/collection';
import { asc, branches, concerns, schemes } from '@mmgc/db';
import { can } from '@mmgc/platform';
import { Alert, PageHeader, Select, buttonClass } from '@mmgc/ui';
import { BandBadge } from '@/components/risk/band-badge';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { TargetForm } from './target-form';

export const dynamic = 'force-dynamic';
const chip = 'inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-sm';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type SP = { tab?: string; period?: string; concernId?: string; branchId?: string; loanType?: string; schemeId?: string; collector?: string; band?: string };

function periodOf(p: string | undefined, today: string): { key: string; from: string; to: string } {
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  const monday = addDays(today, -dow);
  const firstOfMonth = `${today.slice(0, 7)}-01`;
  if (p === 'LAST_WEEK') return { key: p, from: addDays(monday, -7), to: addDays(monday, -1) };
  if (p === 'THIS_MONTH') return { key: p, from: firstOfMonth, to: today };
  if (p === 'LAST_MONTH') { const end = addDays(firstOfMonth, -1); return { key: p, from: `${end.slice(0, 7)}-01`, to: end }; }
  return { key: 'THIS_WEEK', from: monday, to: today };
}

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser({ permission: 'collection.reports' });
  const t = await getTranslations('collection.reports');
  const db = getDb();
  const sp = await searchParams;
  const tab = sp.tab === 'PERFORMANCE' ? 'PERFORMANCE' : 'AGEING';
  const manager = can(user.actor, 'collection.view.all') || (await isCollectionHead(db, user.actor.staffId));
  const qs = (o: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...sp, ...o })) if (v) p.set(k, v);
    return p.toString();
  };
  const tabs = (
    <nav className="flex gap-2" aria-label={t('tabs')}>
      <Link href={`/collection/reports?${qs({ tab: 'AGEING' })}`} className={chip} aria-current={tab === 'AGEING' ? 'page' : undefined}>{t('ageing')}</Link>
      <Link href={`/collection/reports?${qs({ tab: 'PERFORMANCE' })}`} className={chip} aria-current={tab === 'PERFORMANCE' ? 'page' : undefined}>{t('performance')}</Link>
    </nav>
  );
  if (tab === 'PERFORMANCE') {
    const per = periodOf(sp.period, todayIST());
    const r = await collectorPerformance(db, user.actor, { from: per.from, to: per.to });
    const collectors = can(user.actor, 'collection.targets') ? await allCollectors(db) : [];
    return (
      <div className="mx-auto max-w-6xl space-y-4">
        <PageHeader title={t('title')} subtitle={t('performanceSub', { from: per.from, to: per.to })}
          actions={<a href={`/collection/reports/export?kind=PERFORMANCE&from=${per.from}&to=${per.to}`} className={buttonClass('secondary')}>{t('export')}</a>} />
        {tabs}
        <nav className="flex flex-wrap gap-2" aria-label={t('period')}>
          {(['THIS_WEEK', 'LAST_WEEK', 'THIS_MONTH', 'LAST_MONTH'] as const).map((k) => (
            <Link key={k} href={`/collection/reports?${qs({ tab: 'PERFORMANCE', period: k })}`} className={chip} aria-current={per.key === k ? 'page' : undefined}>{t(`periods.${k}`)}</Link>
          ))}
        </nav>
        {r.unreadable > 0 && <Alert tone="warn">{t('unreadable', { count: r.unreadable })}</Alert>}
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-line text-left">
              {['collector', 'due', 'collected', 'pct', 'target', 'promises', 'promisedAmt', 'avgDays', 'followUps', 'upToDate'].map((k) => <th key={k} className="p-2 font-medium">{t(`cols.${k}`)}</th>)}
            </tr></thead>
            <tbody>
              {r.rows.map((x) => (
                <tr key={x.collectorStaffId} className="border-b border-line last:border-0 tabular-nums">
                  <td className="p-2">{x.collectorName}</td><td className="p-2">{formatINR(x.duePaise)}</td><td className="p-2">{formatINR(x.collectedPaise)}</td>
                  <td className="p-2">{x.collectedPct === null ? '—' : `${x.collectedPct.toFixed(1)}%`}</td><td className="p-2">{x.targetPaise === null ? '—' : formatINR(x.targetPaise)}</td>
                  <td className="p-2">{x.promisesKept} / {x.promisesMade}</td><td className="p-2">{formatINR(x.promisePaidPaise)} / {formatINR(x.promisedPaise)}</td>
                  <td className="p-2">{x.avgDaysToCollect ?? '—'}</td><td className="p-2">{x.followUps}</td><td className="p-2">{x.broughtUpToDate}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted">{t('definitions')}</p>
        {collectors.length > 0 && <TargetForm collectors={collectors.map((c) => ({ id: c.id, name: c.name }))} month={todayIST().slice(0, 7)} />}
      </div>
    );
  }
  const band = sp.band && /^\d+$/.test(sp.band) ? Number(sp.band) : undefined;
  const filters = {
    concernId: sp.concernId && UUID.test(sp.concernId) ? sp.concernId : undefined, branchId: sp.branchId && UUID.test(sp.branchId) ? sp.branchId : undefined,
    loanType: sp.loanType && /^[A-Z_]{2,20}$/.test(sp.loanType) ? sp.loanType : undefined, schemeId: sp.schemeId && UUID.test(sp.schemeId) ? sp.schemeId : undefined,
    collectorStaffId: manager && sp.collector && (sp.collector === 'POOL' || UUID.test(sp.collector)) ? sp.collector : undefined, band,
  };
  const [r, cs, bs, ss, risk, collectors] = await Promise.all([
    overdueAgeing(db, user.actor, filters), db.select({ id: concerns.id, name: concerns.name }).from(concerns).orderBy(asc(concerns.name)),
    db.select({ id: branches.id, name: branches.name }).from(branches).orderBy(asc(branches.name)), db.select({ id: schemes.id, name: schemes.name }).from(schemes).orderBy(asc(schemes.name)),
    riskSettings(db), manager ? allCollectors(db) : Promise.resolve([]),
  ]);
  const labels = risk.bands ? [...risk.bands.labels] : null;
  const exportQs = new URLSearchParams(Object.entries({ kind: 'AGEING', ...filters, band: band === undefined ? undefined : String(band) }).filter(([, v]) => v !== undefined) as [string, string][]).toString();
  const sel = (name: string, label: string, opts: { v: string; l: string }[], value?: string) => (
    <label className="text-sm"><span className="mb-1 block text-muted">{label}</span>
      <Select name={name} defaultValue={value ?? ''}><option value="">{t('any')}</option>{opts.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}</Select>
    </label>
  );
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('ageingSub', { date: r.asOf })} actions={<a href={`/collection/reports/export?${exportQs}`} className={buttonClass('secondary')}>{t('export')}</a>} />
      {tabs}
      <form method="get" className="grid gap-3 rounded-xl border border-line bg-surface p-3 sm:grid-cols-3 lg:grid-cols-7">
        <input type="hidden" name="tab" value="AGEING" />
        {sel('concernId', t('f.concern'), cs.map((c) => ({ v: c.id, l: c.name })), filters.concernId)}
        {sel('branchId', t('f.branch'), bs.map((c) => ({ v: c.id, l: c.name })), filters.branchId)}
        {sel('loanType', t('f.type'), LOAN_TYPES.map((v) => ({ v, l: v })), filters.loanType)}
        {sel('schemeId', t('f.scheme'), ss.map((c) => ({ v: c.id, l: c.name })), filters.schemeId)}
        {manager && sel('collector', t('f.collector'), [{ v: 'POOL', l: t('pool') }, ...collectors.map((c) => ({ v: c.id, l: c.name }))], filters.collectorStaffId)}
        {labels && sel('band', t('f.band'), labels.map((l, i) => ({ v: String(i), l })), band === undefined ? undefined : String(band))}
        <div className="flex items-end"><button type="submit" className={buttonClass('primary')}>{t('apply')}</button></div>
      </form>
      {r.unreadable > 0 && <Alert tone="warn">{t('unreadable', { count: r.unreadable })}</Alert>}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-line text-left">
            <th className="p-2 font-medium">{t('cols.loan')}</th><th className="p-2 font-medium">{t('cols.customer')}</th><th className="p-2 font-medium">{t('cols.collector')}</th>
            <th className="p-2 font-medium">{t('cols.band')}</th>
            {AGEING_BUCKETS.map((b) => <th key={b} className="p-2 text-right font-medium">{t(`buckets.${b}`)}</th>)}<th className="p-2 text-right font-medium">{t('cols.total')}</th>
          </tr></thead>
          <tbody>
            {r.rows.map((x) => (
              <tr key={x.loanId} className="border-b border-line last:border-0">
                <td className="p-2 font-mono"><Link href={`/loans/${x.loanId}`} className="hover:underline">{x.loanNo}</Link></td>
                <td className="p-2"><Link href={`/customers/${x.customerId}`} className="hover:underline">{x.customerName}</Link> <span className="text-muted">{x.customerCid}</span></td>
                <td className="p-2">{x.collectorName ?? t('pool')}</td><td className="p-2"><BandBadge band={x.band} labels={labels} /></td>
                {AGEING_BUCKETS.map((b) => <td key={b} className="p-2 text-right tabular-nums">{x.buckets[b] > 0n ? formatINR(x.buckets[b]) : '—'}</td>)}
                <td className="p-2 text-right font-medium tabular-nums">{formatINR(x.totalPaise)}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-line font-medium">
              <td className="p-2" colSpan={4}>{t('cols.total')} ({r.rows.length})</td>
              {AGEING_BUCKETS.map((b) => <td key={b} className="p-2 text-right tabular-nums">{formatINR(r.totals[b])}</td>)}
              <td className="p-2 text-right tabular-nums">{formatINR(r.totals.total)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
