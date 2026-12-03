// Stage 6 · F: /collection/waivers — the monthly waiver report (PDF §10.2): every waiver posted in the month, who asked,
// why, and whether it was reversed with its payment. MD / OH (waivers.report).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR, todayIST } from '@mmgc/domain';
import { waiverReport } from '@mmgc/lending';
import { Badge, Button, Field, Input, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await requireUser({ permission: 'waivers.report' });
  const t = await getTranslations('waivers');
  const sp = await searchParams;
  const month = sp.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month) ? sp.month : todayIST().slice(0, 7);
  const rows = await waiverReport(getDb(), user.actor, month);
  const live = rows.filter((r) => !r.reversed);
  const total = live.reduce((a, r) => a + r.interestPaise + r.penalPaise, 0n);
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={t('report.title')} subtitle={t('report.total', { amount: formatINR(total) })} />
      <form method="get" className="flex flex-wrap items-end gap-3">
        <Field label={t('report.month')} htmlFor="wr-month"><Input id="wr-month" name="month" type="month" defaultValue={month} /></Field>
        <Button type="submit" variant="secondary">{t('report.show')}</Button>
      </form>
      {rows.length === 0 ? <p className="text-sm text-muted">{t('report.none')}</p> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>{(['date', 'ref', 'loan', 'customer', 'interest', 'penal', 'reason', 'raisedBy'] as const).map((k) => <th key={k} className="px-3 py-2 font-medium">{t(`report.cols.${k}`)}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={`${r.ref}-${r.date}`}>
                  <td className="px-3 py-2 tabular-nums">{r.date}</td>
                  <td className="px-3 py-2">{r.ref} {r.reversed && <Badge tone="warn">{t('report.reversed')}</Badge>}</td>
                  <td className="px-3 py-2">{r.subHead}</td>
                  <td className="px-3 py-2"><Link href={`/customers/${r.customerCid}`} className="text-accent underline-offset-2 hover:underline">{r.customerName}</Link></td>
                  <td className="px-3 py-2 tabular-nums">{formatINR(r.interestPaise)}</td>
                  <td className="px-3 py-2 tabular-nums">{formatINR(r.penalPaise)}</td>
                  <td className="px-3 py-2">{t(`reasons.${r.reason}`)}{r.note ? ` — ${r.note}` : ''}</td>
                  <td className="px-3 py-2">{r.raisedBy}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
