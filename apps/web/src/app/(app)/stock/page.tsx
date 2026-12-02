// Owner: 3b track D. Gold MMGC owns, for sale (lots of completed purchases), branch-scoped. Cost = what the purchase's
// posting put into stock. No sale of stock in 3b (not in the spec).
import { getTranslations } from 'next-intl/server';
import { dayLabel, listStock } from '@mmgc/lending';
import { listBranches } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { StockList } from './stock-list';

export default async function Page() {
  const user = await requireUser({ permission: 'stock.view' });
  const t = await getTranslations('purchase');
  const db = getDb();
  const [rows, branches] = await Promise.all([listStock(db, user.actor, {}), listBranches(db)]);
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  return (
    <div className="space-y-4">
      <PageHeader title={t('stockTitle')} subtitle={t('stockSubtitle')} />
      <StockList rows={rows.map((r) => ({ ...r, branchName: branchName.get(r.branchId) ?? '—', costPaise: r.costPaise.toString(), boughtOn: dayLabel(r.boughtOn) }))} />
      <p className="text-sm text-muted">{t('stock.noSale')}</p>
    </div>
  );
}
