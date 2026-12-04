// Stage 7 · D2: /investments/payout-runs — investor payout runs, newest first; Accounts prepares the next one for a branch.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { listPayoutRuns } from '@mmgc/funding';
import { can, listBranches } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { PreparePayoutRunForm } from '../../investors/forms';

export const dynamic = 'force-dynamic';
const link = 'text-accent underline-offset-2 hover:underline';
const tone = (s: string) => (s === 'COMPLETED' ? 'ok' : s === 'CANCELLED' ? 'neutral' : 'warn') as 'ok' | 'neutral' | 'warn';

export default async function PayoutRunsPage() {
  const user = await requireUser({ permission: 'investors.view' });
  const t = await getTranslations('investors.payoutRuns');
  const db = getDb();
  const [rows, branches] = await Promise.all([listPayoutRuns(db, user.actor), listBranches(db, { activeOnly: true })]);
  const mine = branches.filter((b) => can(user.actor, 'investments.payout.prepare', { branchId: b.id }));
  const names = new Map(branches.map((b) => [b.id, b.name]));
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <p className="text-sm"><Link className={link} href="/investments">{t('back')}</Link></p>
      {mine.length > 0 && (
        <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <h2 className="text-base font-semibold">{t('prepareTitle')}</h2>
          <PreparePayoutRunForm branches={mine.map((b) => ({ id: b.id, name: b.name }))} />
        </section>
      )}
      {rows.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="text-left text-muted"><tr>{(['ref', 'branch', 'upTo', 'payouts', 'tds', 'net', 'status'] as const).map((k) => <th key={k} className="px-3 py-2 font-medium">{t(`cols.${k}`)}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-2"><Link className={`${link} inline-flex min-h-11 items-center font-medium`} href={`/investments/payout-runs/${r.id}`}>{r.ref}</Link></td>
                  <td className="px-3 py-2">{names.get(r.branchId) ?? ''}</td>
                  <td className="px-3 py-2 tabular-nums">{r.upTo}</td>
                  <td className="px-3 py-2">{t('counts', { paid: r.paid, toPay: r.toPay, held: r.held })}</td>
                  <td className="px-3 py-2 tabular-nums">{formatINR(r.tdsPaise)}</td>
                  <td className="px-3 py-2 tabular-nums">{formatINR(r.netPaise)}</td>
                  <td className="px-3 py-2"><Badge tone={tone(r.status)}>{t(`status_${r.status}`)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
