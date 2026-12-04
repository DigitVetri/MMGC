// Stage 7 · D: /investments — every investment, newest first: what waits for an MD or for Accounts, and what runs.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { listInvestments } from '@mmgc/funding';
import { can } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';
const link = 'text-accent underline-offset-2 hover:underline';

export default async function InvestmentsPage() {
  const user = await requireUser({ permission: 'investors.view' });
  const t = await getTranslations('investors');
  const rows = await listInvestments(getDb(), user.actor);
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={t('investmentsTitle')} subtitle={t('investmentsSubtitle')} />
      <div className="flex flex-wrap gap-4 text-sm">
        <Link className={link} href="/investors">{t('title')}</Link>
        {can(user.actor, 'investments.record') && <Link className={link} href="/investments/new">{t('record')}</Link>}
        <Link className={link} href="/investments/payout-runs">{t('payoutRunsLink')}</Link>
        <Link className={link} href="/investments/opening">{t('opening.title')}</Link>
      </div>
      {rows.length === 0 ? <p className="text-sm text-muted">{t('noInvestments')}</p> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="text-left text-muted"><tr>{(['ref', 'investor', 'amount', 'rate', 'tenure', 'frequency', 'dates', 'status'] as const).map((k) => <th key={k} className="px-3 py-2 font-medium">{t(`icols.${k}`)}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {rows.map((i) => (
                <tr key={i.id}>
                  <td className="px-3 py-2"><Link className={`${link} inline-flex min-h-11 items-center font-medium`} href={`/investments/${i.id}`}>{i.ref}</Link></td>
                  <td className="px-3 py-2"><Link className={link} href={`/investors/${i.investorId}`}>{i.investorName}</Link> · {i.investorRef}</td>
                  <td className="px-3 py-2 tabular-nums">{formatINR(i.amountPaise)}</td>
                  <td className="px-3 py-2 tabular-nums">{(i.rateBpsPerYear / 100).toFixed(2)} %</td>
                  <td className="px-3 py-2">{t('months', { n: i.tenureMonths })}</td>
                  <td className="px-3 py-2">{t(`frequency_${i.frequency}`)}</td>
                  <td className="px-3 py-2 tabular-nums">{i.startDate ? `${i.startDate} → ${i.maturityDate}` : '—'}</td>
                  <td className="px-3 py-2"><Badge tone={i.status === 'CONFIRMED' ? 'ok' : i.status === 'CANCELLED' ? 'neutral' : 'warn'}>{t(`invStatus_${i.status}`)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
