// Stage 7 · F: /profit — contribution per loan rolled up by scheme, concern, staff member, month or loan type (MDs, OH).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { PROFIT_GROUPS, loanProfits, rollUpProfits, type ProfitGroup } from '@mmgc/funding';
import { Alert, Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';
const td = 'py-1 pr-3 text-right tabular-nums';

export default async function ProfitPage({ searchParams }: { searchParams: Promise<{ by?: string }> }) {
  const user = await requireUser({ permission: 'profit.view' });
  const t = await getTranslations('profit');
  const sp = await searchParams;
  const by: ProfitGroup = (PROFIT_GROUPS as readonly string[]).includes(sp.by ?? '') ? (sp.by as ProfitGroup) : 'scheme';
  const { rows, averageCost } = await loanProfits(getDb(), user.actor);
  const groups = rollUpProfits(rows, by);
  const incomplete = rows.filter((r) => r.contributionPaise === null).length;
  const total = groups.reduce((s, g) => s + g.knownPaise, 0n);
  const worst = [...rows].sort((a, b) => Number(a.knownPaise - b.knownPaise)).slice(0, 25);
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {incomplete > 0 && <Alert tone="warn">{t('incomplete', { n: incomplete })} <Link className="underline" href="/admin/settings">{t('settings')}</Link></Alert>}
      <p className="text-sm">{averageCost ? t('avgCost', { pct: (averageCost.bps / 100).toFixed(2) }) : t('avgCostNotSet')} · {t('total', { amount: formatINR(total), n: rows.length })}</p>
      <nav className="flex flex-wrap gap-2 text-sm" aria-label={t('groupBy')}>
        {PROFIT_GROUPS.map((g) => <Link key={g} href={`/profit?by=${g}`} className={`min-h-11 rounded-lg border px-3 py-2 ${g === by ? 'border-brand font-semibold' : 'border-line'}`}>{t(`by_${g}`)}</Link>)}
      </nav>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface p-3">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-muted"><th className="py-1 pr-3">{t(`by_${by}`)}</th><th className={td}>{t('loans')}</th><th className={td}>{t('lent')}</th><th className={td}>{t('income')}</th><th className={td}>{t('costOfFunds')}</th><th className={td}>{t('staffCost')}</th><th className={td}>{t('expectedLoss')}</th><th className={td}>{t('contribution')}</th></tr></thead>
          <tbody className="divide-y divide-line">
            {groups.map((g) => (
              <tr key={g.key}>
                <td className="py-1 pr-3">{g.key}{g.incomplete > 0 && <> <Badge tone="warn">{t('incompleteBadge', { n: g.incomplete })}</Badge></>}</td>
                <td className={td}>{g.loans}</td><td className={td}>{formatINR(g.principalPaise)}</td><td className={td}>{formatINR(g.incomePaise)}</td><td className={td}>{formatINR(g.costOfFundsPaise)}</td>
                <td className={td}>{formatINR(g.staffCostPaise)}</td><td className={td}>{formatINR(g.expectedLossPaise)}</td><td className={`${td} font-semibold ${g.knownPaise < 0n ? 'text-danger' : ''}`}>{formatINR(g.knownPaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <section className="space-y-2">
        <h2 className="text-base font-semibold">{t('lowest')}</h2>
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
          {worst.map((r) => (
            <li key={r.loanId} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <Link className="underline" href={`/profit/loans/${r.loanId}`}>{r.loanNo}</Link>
              <span className="text-muted">{r.concernName} · {r.schemeName ?? '—'} · {formatINR(r.principalPaise)}</span>
              <span className={`tabular-nums font-semibold ${r.knownPaise < 0n ? 'text-danger' : ''}`}>{formatINR(r.knownPaise)}{r.contributionPaise === null && <> <Badge tone="warn">{t('incompleteOne')}</Badge></>}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
