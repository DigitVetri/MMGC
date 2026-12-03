// Owner: 3b track A. Take a payment (find the loan → its payment form, final review P-I4) and today’s receipts (my
// branch); a receipt opens /payments/[id].
import { getFormatter, getTranslations } from 'next-intl/server';
import { isIsoDate, todayIST } from '@mmgc/domain';
import { listReceipts } from '@mmgc/lending';
import { Button, Card, CardBody, Field, Input, Money, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { FindLoan } from '../loans/close/find-loan';
import { ReceiptsTable } from './_components/receipts-table';

export default async function Page({ searchParams }: { searchParams: Promise<{ date?: string; q?: string }> }) {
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
      <section aria-labelledby="take-payment" className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <h2 id="take-payment" className="font-semibold">{t('find.title')}</h2>
        <p className="text-sm text-muted">{t('find.intro')}</p>
        <FindLoan actor={user.actor} q={sp.q ?? ''} action="/payments" linkLabel="payment" path={(id) => `/loans/${id}#payment`} />
      </section>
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
