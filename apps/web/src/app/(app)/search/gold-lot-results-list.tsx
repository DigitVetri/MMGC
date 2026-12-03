// Owner: Stage 4 track A (global search result kind "Gold lot"): the group shown on the search page.
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Badge, Card, CardHeader } from '@mmgc/ui';
import type { GlobalSearchLot } from './gold-lot-results';

export function GoldLotResults({ lots }: { lots: GlobalSearchLot[] }) {
  const t = useTranslations('custody.search');
  return (
    <Card>
      <CardHeader title={t('group')} />
      <ul className="divide-y divide-line">
        {lots.map((l) => (
          <li key={l.id}>
            <Link href={`/custody/lots/${l.id}`} className="flex min-h-11 items-center gap-2 px-4 py-3 hover:bg-sunken">
              <span className="font-medium tabular-nums">{l.lotNo}</span>
              {l.loanSubHead && <span className="text-sm tabular-nums text-muted">· {l.loanSubHead}</span>}
              {l.frozen && <Badge tone="danger">{t('frozen')}</Badge>}
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
