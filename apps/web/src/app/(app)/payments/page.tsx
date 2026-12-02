// Owner: 3b track A. Today’s receipts (my branch); a receipt opens /payments/[id].
// Contract placeholder: replace the body; keep the requireUser({ permission }) gate and an h1.
import { getFormatter, getTranslations } from 'next-intl/server';
import { isIsoDate, todayIST } from '@mmgc/domain';
import { listReceipts } from '@mmgc/lending';
import { Button, Card, CardBody, Field, Input, Money, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ReceiptsTable } from './_components/receipts-table';

export default async function Page({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const user = await requireUser({ permission: 'payments.post' });
  const t = await getTranslations('payments');
  const format = await getFormatter();
  const sp = await searchParams;
  const today = todayIST();
  const date = sp.date && isIsoDate(sp.date) && sp.date <= today ? sp.date : today;
  const rows = await listReceipts(getDb(), user.actor, { businessDate: date });
  const live = rows.filter((r) => !r.reversed);
  const total = (m?: string) => live.filter((r) => !m || r.mode === m).reduce((s, r) => s + r.amountPaise, 0n);
  const shown = format.dateTime(new Date(`${date}T00:00:00+05:30`), { dateStyle: 'medium' });
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={date === today ? t('subtitle') : t('subtitleOn', { date: shown })} />
      <Card>
        <CardBody className="flex flex-wrap items-end justify-between gap-4">
          <form method="get" className="flex flex-wrap items-end gap-3">
            <Field label={t('list.date')} htmlFor="receipts-date">
              <Input id="receipts-date" name="date" type="date" defaultValue={date} max={today} />
            </Field>
            <Button type="submit" variant="secondary">{t('list.show')}</Button>
          </form>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
            {[['total', undefined], ['CASH', 'CASH'], ['UPI', 'UPI'], ['BANK', 'BANK']].map(([k, m]) => (
              <div key={k}>
                <dt className="text-muted">{k === 'total' ? t('list.total') : t(`modes.${k}`)}</dt>
                <dd className="font-semibold"><Money paise={total(m)} /></dd>
              </div>
            ))}
          </dl>
        </CardBody>
      </Card>
      <ReceiptsTable
        caption={t('list.caption', { date: shown })}
        rows={rows.map((r) => ({
          paymentId: r.paymentId, receiptNo: r.receiptNo, subHead: r.subHead, customerName: r.customerName, customerCid: r.customerCid, mode: r.mode,
          amountPaise: r.amountPaise.toString(), receivedByName: r.receivedByName, reversed: r.reversed,
        }))}
      />
    </div>
  );
}
