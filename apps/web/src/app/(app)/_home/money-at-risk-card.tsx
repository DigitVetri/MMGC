// Owner: Stage 5 track B (home slot; Stage 6 moves it onto the management dashboard). Money at risk: total, count, age
// groups (DV 5.113) — each figure opens the list. Shown to moneyAtRisk.view holders.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { can, type Actor } from '@mmgc/platform';
import { moneyAtRiskTile } from '@mmgc/takeovers';
import { Card, CardBody, CardHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';

export async function MoneyAtRiskCard({ actor }: { actor: Actor }) {
  if (!can(actor, 'moneyAtRisk.view')) return null;
  const t = await getTranslations('moneyAtRisk');
  const tile = await moneyAtRiskTile(getDb(), actor);
  return (
    <Card>
      <CardHeader title={t('card.title')} />
      <CardBody className="space-y-2">
        <Link href="/takeovers/money-at-risk" className="block text-2xl font-semibold tabular-nums underline-offset-4 hover:underline">{formatINR(tile.totalPaise)}</Link>
        <p className="text-sm text-muted">{t('card.count', { count: tile.count })}</p>
        <ul className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <li key={i}><Link className="underline" href={`/takeovers/money-at-risk?group=${i}`}>{t(`group.${i}`)}: {formatINR(tile.byAgeGroup[i]!)} ({tile.countByAgeGroup[i]})</Link></li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}
