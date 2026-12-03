// Stage 7 · B: /funding/pledges — gold pledged with banks and NBFCs in IPM members' names (PDF §7.6): what is open, how
// much was borrowed, when it is due, and the interest owed so far (accrued daily).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { listPledges } from '@mmgc/funding';
import { can } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';
const link = 'inline-flex min-h-11 items-center font-medium text-accent underline-offset-2 hover:underline';
const tone = (s: string) => (s === 'ACTIVE' ? 'ok' : s === 'CANCELLED' || s === 'RELEASED' ? 'neutral' : 'warn') as 'ok' | 'neutral' | 'warn';

export default async function Page({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const user = await requireUser({ permission: 'pledges.view' });
  const t = await getTranslations('funding');
  const all = (await searchParams).all === '1';
  const rows = await listPledges(getDb(), user.actor, { open: !all });
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={t('pledges.title')} subtitle={t('pledges.subtitle')} />
      <div className="flex flex-wrap items-center gap-4 text-sm">
        {can(user.actor, 'pledges.manage') && <Link href="/funding/pledges/new" className={link}>{t('pledges.new')}</Link>}
        <Link href="/funding/pledges/opening" className={link}>{t('pledges.opening')}</Link>
        <Link href="/funding/pledges/optimiser" className={link}>{t('pledges.optimiser')}</Link>
        <Link href={all ? '/funding/pledges' : '/funding/pledges?all=1'} className={link}>{t(all ? 'pledges.openOnly' : 'pledges.all')}</Link>
      </div>
      {rows.length === 0 ? <p className="text-sm text-muted">{t('pledges.empty')}</p> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>{(['colRef', 'colMember', 'colInstitution', 'colAmount', 'colDue', 'colLots', 'colAccrued', 'colStatus'] as const).map((k) => <th key={k} className="px-3 py-2 font-medium">{t(`pledges.${k}`)}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((p) => (
                <tr key={p.id}>
                  <td className="px-3 py-2"><Link href={`/funding/pledges/${p.id}`} className={link}>{p.ref}</Link></td>
                  <td className="px-3 py-2">{p.memberName} <span className="text-muted">({p.memberRef})</span></td>
                  <td className="px-3 py-2">{p.institution}</td>
                  <td className="px-3 py-2 tabular-nums">{formatINR(p.receivedPaise ?? p.amountPaise)}</td>
                  <td className="px-3 py-2 tabular-nums">{p.dueDate ?? '—'}</td>
                  <td className="px-3 py-2 tabular-nums">{p.lots}</td>
                  <td className="px-3 py-2 tabular-nums">{formatINR(p.accruedPaise)}</td>
                  <td className="px-3 py-2"><Badge tone={tone(p.status)}>{t(`pledgeStatus.${p.status}`)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
