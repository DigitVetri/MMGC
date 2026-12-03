// Owner: Stage 5 track E. /takeovers/intelligence (PDF §11.6) — MDs and OH; filters in the URL (from, to, branch); tables
// scroll sideways on phones; every table is the data (no chart needed).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR, isIsoDate, isUuid } from '@mmgc/domain';
import { listBranches } from '@mmgc/platform';
import { takeoverIntelligence } from '@mmgc/takeovers';
import { Button, Card, CardBody, CardHeader, Field, Input, Select } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

const pct = (b: number | null) => (b === null ? '—' : `${(b / 100).toFixed(2)} %`);

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="text-left">{head.map((h) => <th key={h} className="py-2 pr-3">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-border">{r.map((c, j) => <td key={j} className="py-2 pr-3">{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireUser({ permission: 'takeover.intelligence.view' });
  const t = await getTranslations('takeoverReports');
  const sp = await searchParams;
  const db = getDb();
  const filters = {
    from: sp.from && isIsoDate(sp.from) ? sp.from : undefined, to: sp.to && isIsoDate(sp.to) ? sp.to : undefined,
    branchId: sp.branch && isUuid(sp.branch) ? sp.branch : null,
  };
  const r = await takeoverIntelligence(db, user.actor, filters);
  const branches = await listBranches(db);
  const bName = new Map(branches.map((b) => [b.id, b.name]));
  const staffNames = new Map((await db.query.staff.findMany({ columns: { id: true, name: true } })).map((s) => [s.id, s.name]));
  const none = <p className="text-sm text-muted">{t('none')}</p>;
  const qs = new URLSearchParams({ from: r.from, to: r.to, ...(filters.branchId ? { branch: filters.branchId } : {}) }).toString();
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <p className="text-sm text-muted">{t('subtitle')}</p>
      <form className="grid gap-3 sm:grid-cols-4" method="get">
        <Field label={t('from')} htmlFor="i-from"><Input id="i-from" name="from" type="date" defaultValue={r.from} /></Field>
        <Field label={t('to')} htmlFor="i-to"><Input id="i-to" name="to" type="date" defaultValue={r.to} /></Field>
        <Field label={t('branch')} htmlFor="i-br">
          <Select id="i-br" name="branch" defaultValue={filters.branchId ?? ''}><option value="">{t('allBranches')}</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
        </Field>
        <div className="flex items-end gap-2"><Button type="submit">{t('show')}</Button><Link className="min-h-11 py-2 text-sm underline" href={`/takeovers/intelligence/export?${qs}`}>{t('export')}</Link></div>
      </form>
      <Card>
        <CardHeader title={t('summary')} />
        <CardBody>
          <Table head={[t('measure'), t('value')]} rows={[
            [t('enquiryToTakeover'), pct(r.enquiryToTakeoverBps)], [t('takeoverToLoan'), pct(r.takeoverToLoanBps)],
            [t('rateDifference'), r.avgRateDifferenceBps === null ? '—' : t('perMonth', { pct: (r.avgRateDifferenceBps / 100).toFixed(2) })],
          ]} />
        </CardBody>
      </Card>
      <Card><CardHeader title={t('byLender')} /><CardBody>{r.byLender.length === 0 ? none : (
        <Table head={[t('lender'), t('takeovers'), t('amount'), t('avgRate'), t('perGram')]} rows={r.byLender.map((l) => [
          l.lenderName, l.takeovers, formatINR(l.amountPaise), l.avgRateBpsPerMonth === null ? '—' : t('perMonth', { pct: (l.avgRateBpsPerMonth / 100).toFixed(2) }),
          l.loanPerGramPaise === null ? '—' : formatINR(l.loanPerGramPaise)])} />
      )}</CardBody></Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card><CardHeader title={t('byBranch')} /><CardBody>{r.byBranch.length === 0 ? none : <Table head={[t('branch'), t('takeovers'), t('amount')]} rows={r.byBranch.map((b) => [bName.get(b.branchId) ?? '—', b.takeovers, formatINR(b.amountPaise)])} />}</CardBody></Card>
        <Card><CardHeader title={t('byMonth')} /><CardBody>{r.byMonth.length === 0 ? none : <Table head={[t('month'), t('takeovers'), t('amount')]} rows={r.byMonth.map((m) => [m.month, m.takeovers, formatINR(m.amountPaise)])} />}</CardBody></Card>
        <Card><CardHeader title={t('byStaff')} /><CardBody>{r.byStaff.length === 0 ? none : <Table head={[t('raisedBy'), t('takeovers')]} rows={r.byStaff.map((s) => [staffNames.get(s.staffId) ?? '—', s.takeovers])} />}</CardBody></Card>
        <Card><CardHeader title={t('reasons')} /><CardBody>{r.switchReasons.length === 0 ? none : <Table head={[t('reason'), t('takeovers')]} rows={r.switchReasons.map((s) => [s.code === 'NOT_SAID' ? t('notSaid') : s.code, s.count])} />}</CardBody></Card>
      </div>
      <Card><CardHeader title={t('newLenders')} /><CardBody>{r.newLenders.length === 0 ? none : (
        <Table head={[t('lender'), t('fundings'), t('daysToRepay')]} rows={r.newLenders.map((n) => [n.lenderName, n.fundings, n.avgDaysToRepay ?? '—'])} />
      )}</CardBody></Card>
    </div>
  );
}
