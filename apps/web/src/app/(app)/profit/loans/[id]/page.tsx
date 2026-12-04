// Stage 7 · F: /profit/loans/[id] — one loan's contribution, every term explained (PDF §11.5).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { loanProfit } from '@mmgc/funding';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function LoanProfitPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'profit.view' });
  const t = await getTranslations('profit');
  const p = await loanProfit(getDb(), user.actor, (await params).id);
  const pct = (bps: number) => (bps / 100).toFixed(2);
  const explain = {
    income: t('explain.income'),
    costOfFunds: p.costOfFunds.paise === null ? t('explain.costNotSet') : t('explain.cost', { lent: formatINR(p.principalPaise), pct: pct(p.averageCost!.bps), days: p.daysOut }),
    staffCost: p.staffCost.paise === null ? t(`explain.${p.staffCost.note}`, { type: p.type }) : t('explain.staff', { type: p.type }),
    expectedLoss: p.expectedLoss.paise === null ? t(`explain.${p.expectedLoss.note}`) : t('explain.loss', { lent: formatINR(p.principalPaise), pct: pct(p.lossBps!), band: (p.band ?? 0) + 1 }),
  };
  const line = (k: keyof typeof explain, sign: string) => {
    const v = p[k].paise;
    return (
      <li key={k} className="grid gap-1 p-3 sm:grid-cols-[12rem_10rem_1fr]">
        <span className="font-medium">{t(k)}</span>
        <span className="tabular-nums">{v === null ? <Badge tone="warn">{t('notSet')}</Badge> : `${sign}${formatINR(v)}`}</span>
        <span className="text-xs text-muted">{explain[k]}</span>
      </li>
    );
  };
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title={t('loanTitle', { loanNo: p.loanNo })} subtitle={`${p.concernName} · ${p.schemeName ?? '—'} · ${formatINR(p.principalPaise)} · ${p.loanDate} · ${t('daysOut', { days: p.daysOut })}`} />
      <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
        {line('income', '+ ')}{line('costOfFunds', '− ')}{line('staffCost', '− ')}{line('expectedLoss', '− ')}
        <li className="grid gap-1 p-3 font-semibold sm:grid-cols-[12rem_10rem_1fr]">
          <span>{t('contribution')}</span>
          <span className={`tabular-nums ${p.knownPaise < 0n ? 'text-danger' : ''}`}>{formatINR(p.knownPaise)}</span>
          <span className="text-xs font-normal text-muted">{p.contributionPaise === null ? t('explain.incomplete') : t('explain.complete')}</span>
        </li>
      </ul>
      <p className="text-sm"><Link className="underline" href={`/loans/${p.loanId}`}>{t('openLoan')}</Link> · <Link className="underline" href="/profit">{t('back')}</Link></p>
    </div>
  );
}
