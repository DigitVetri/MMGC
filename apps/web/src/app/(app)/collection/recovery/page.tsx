// Stage 6 · E2: /collection/recovery — running cases first, with the step each has reached.
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { listRecoveryCases } from '@mmgc/collection';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';
const chip = 'inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-sm';

export default async function Page({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const user = await requireUser({ permission: 'recovery.view' });
  const t = await getTranslations('recovery');
  const format = await getFormatter();
  const all = (await searchParams).all === '1';
  const rows = await listRecoveryCases(getDb(), user.actor, { live: !all });
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <nav className="flex gap-2" aria-label={t('title')}>
        <Link href="/collection/recovery" className={chip} aria-current={!all ? 'page' : undefined}>{t('live')}</Link>
        <Link href="/collection/recovery?all=1" className={chip} aria-current={all ? 'page' : undefined}>{t('all')}</Link>
      </nav>
      {rows.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>{(['ref', 'loan', 'customer', 'opened', 'progress', 'next', 'from', 'status'] as const).map((k) => <th key={k} className="px-3 py-2 font-medium">{t(`cols.${k}`)}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-2"><Link href={`/collection/recovery/${r.id}`} className="inline-flex min-h-11 items-center font-medium text-accent underline-offset-2 hover:underline">{r.ref}</Link></td>
                  <td className="px-3 py-2"><Link href={`/loans/${r.loanId}`} className="text-accent underline-offset-2 hover:underline">{r.loanNo}</Link></td>
                  <td className="px-3 py-2"><Link href={`/customers/${r.customerCid}`} className="text-accent underline-offset-2 hover:underline">{r.customerName}</Link></td>
                  <td className="px-3 py-2 tabular-nums">{format.dateTime(r.openedAt, { dateStyle: 'medium' })}</td>
                  <td className="px-3 py-2 tabular-nums">{r.stepsDone} / {r.stepsTotal}</td>
                  <td className="px-3 py-2">{r.nextKind ? t(`step.${r.nextKind}`) : '—'}</td>
                  <td className="px-3 py-2 tabular-nums">{r.nextEarliest ?? '—'}</td>
                  <td className="px-3 py-2"><Badge tone={r.status === 'OPEN' || r.status === 'PAUSED' ? 'warn' : 'ok'}>{t(`status.${r.status}`)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
