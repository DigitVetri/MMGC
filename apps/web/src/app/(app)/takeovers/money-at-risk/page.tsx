// Owner: Stage 5 track B. /takeovers/money-at-risk — money paid to other lenders whose gold is not secured yet: oldest
// first, age, age group (DV 5.113), escalation level reached; raisers see their own cases (DV 5.115).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { listMoneyAtRisk, moneyAtRiskTile } from '@mmgc/takeovers';
import { Badge, Card, CardBody, CardHeader, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: { searchParams: Promise<{ group?: string }> }) {
  const user = await requireUser({ anyPermission: ['moneyAtRisk.view', 'takeover.raise'] });
  const t = await getTranslations('moneyAtRisk');
  const db = getDb();
  const g = Number((await searchParams).group);
  const group = [0, 1, 2, 3].includes(g) ? (g as 0 | 1 | 2 | 3) : undefined;
  const [rows, tile] = await Promise.all([listMoneyAtRisk(db, user.actor, { ageGroup: group }), moneyAtRiskTile(db, user.actor)]);
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <nav className="flex flex-wrap gap-2" aria-label={t('groups')}>
        <Link href="/takeovers/money-at-risk" className="inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-sm" aria-current={group === undefined ? 'page' : undefined}>
          {t('all', { amount: formatINR(tile.totalPaise), count: tile.count })}
        </Link>
        {[0, 1, 2, 3].map((i) => (
          <Link key={i} href={`/takeovers/money-at-risk?group=${i}`} className="inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-sm" aria-current={group === i ? 'page' : undefined}>
            {t(`group.${i}`)}: {formatINR(tile.byAgeGroup[i]!)} ({tile.countByAgeGroup[i]})
          </Link>
        ))}
      </nav>
      <Card>
        <CardHeader title={t('listTitle', { count: rows.length })} />
        <CardBody>
          {rows.length === 0 ? <p className="text-sm text-muted">{t('empty')}</p> : (
            <ul className="divide-y divide-line">
              {rows.map((r) => (
                <li key={r.id}>
                  <Link href={`/takeovers/${r.takeoverId}`} className="grid min-h-11 gap-1 py-3 hover:bg-sunken sm:grid-cols-[8rem_1fr_8rem_8rem] sm:items-center">
                    <span className="font-mono">{r.takeoverRef}</span>
                    <span className="tabular-nums">{formatINR(r.amountPaise)}</span>
                    <span className="text-sm">{t('age', { hours: r.ageHours })}</span>
                    <span>{r.status === 'IN_RECOVERY' ? <Badge tone="danger">{t('inRecovery')}</Badge> : <Badge tone={r.escalationLevel >= 3 ? 'danger' : r.escalationLevel > 0 ? 'warn' : 'navy'}>{t(`level.${r.escalationLevel}`)}</Badge>}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
