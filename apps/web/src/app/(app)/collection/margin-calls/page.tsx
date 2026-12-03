// Stage 6 · E1: /collection/margin-calls — running calls first (deadline order), then the closed ones.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { listMarginCalls } from '@mmgc/collection';
import { formatBps, formatINR } from '@mmgc/domain';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';
const chip = 'inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-sm';
const grams = (mg: bigint) => `${mg / 1000n}.${(mg % 1000n).toString().padStart(3, '0')} g`;

export default async function Page({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const user = await requireUser({ permission: 'marginCall.view' });
  const t = await getTranslations('marginCalls');
  const all = (await searchParams).all === '1';
  const rows = await listMarginCalls(getDb(), user.actor, { live: !all });
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <nav className="flex gap-2" aria-label={t('title')}>
        <Link href="/collection/margin-calls" className={chip} aria-current={!all ? 'page' : undefined}>{t('live')}</Link>
        <Link href="/collection/margin-calls?all=1" className={chip} aria-current={all ? 'page' : undefined}>{t('all')}</Link>
      </nav>
      {rows.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>{(['ref', 'loan', 'customer', 'ltv', 'cure', 'payment', 'gold', 'deadline', 'status'] as const).map((k) => <th key={k} className="px-3 py-2 font-medium">{t(`cols.${k}`)}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-2"><Link href={`/collection/margin-calls/${r.id}`} className="inline-flex min-h-11 items-center font-medium text-accent underline-offset-2 hover:underline">{r.ref}</Link></td>
                  <td className="px-3 py-2"><Link href={`/loans/${r.loanId}`} className="text-accent underline-offset-2 hover:underline">{r.loanNo}</Link></td>
                  <td className="px-3 py-2"><Link href={`/customers/${r.customerCid}`} className="text-accent underline-offset-2 hover:underline">{r.customerName}</Link></td>
                  <td className="px-3 py-2 tabular-nums">{formatBps(r.ltvBps)}</td>
                  <td className="px-3 py-2 tabular-nums">{formatBps(r.cureLtvBps)}</td>
                  <td className="px-3 py-2 tabular-nums">{formatINR(r.paymentPaise)}</td>
                  <td className="px-3 py-2 tabular-nums">{r.goldMg === null ? '—' : grams(r.goldMg)}</td>
                  <td className="px-3 py-2 tabular-nums">{r.deadline ?? '—'}</td>
                  <td className="px-3 py-2"><Badge tone={r.status === 'OPEN' || r.status === 'AWAITING_APPROVAL' ? 'warn' : r.status === 'LAPSED' ? 'danger' : 'ok'}>{t(`status.${r.status}`)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
