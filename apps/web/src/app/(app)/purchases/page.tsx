// Owner: 3b track D. Gold purchases — ?request=<id> opens a returned GOLD_PURCHASE.
// The list (newest first, branch-scoped) with a side panel (F1/F2); "Buy gold" starts a new one.
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { dayLabel, listPurchaseRows, purchaseIdOfRequest } from '@mmgc/lending';
import { PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { PurchaseList, type PurchaseRowView } from './purchase-list';

type SP = Promise<{ request?: string; status?: string }>;

export default async function Page({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'purchase.request' });
  const t = await getTranslations('purchase');
  const sp = await searchParams;
  const db = getDb();
  if (sp.request) {
    const id = await purchaseIdOfRequest(db, user.actor, sp.request);
    if (id) redirect(`/purchases/${id}`);
  }
  const rows: PurchaseRowView[] = (await listPurchaseRows(db, user.actor, { status: sp.status })).map((v) => ({
    id: v.id, ref: v.ref, status: v.status, source: v.quote.source, customerName: v.customerName, customerCid: v.customerCid,
    netPaise: v.quote.netPayablePaise.toString(), netMg: v.quote.netMg, rateDate: dayLabel(v.quote.rateDate),
  }));
  return (
    <div className="space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={<Link href="/purchases/new" className={buttonClass()}>{t('buy')}</Link>} />
      <PurchaseList rows={rows} />
    </div>
  );
}
