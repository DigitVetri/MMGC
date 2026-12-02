// Owner: 3b track C. "Find the loan" for the start screen's Close a loan / Part release (search open gold loans by
// number or customer; branch-scoped by listLoans), each row linking to the loan's close / part-release screen.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { dayLabel, listLoans } from '@mmgc/lending';
import type { Actor } from '@mmgc/platform';
import { Button, Field, Input, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';

export async function FindLoan({ actor, q, action, linkLabel, path }: {
  actor: Actor; q: string; action: string; linkLabel: 'close' | 'partRelease'; path: (id: string) => string;
}) {
  const t = await getTranslations('closing.find');
  const tp = await getTranslations('partRelease.find');
  const text = q.trim().slice(0, 100);
  const rows = text ? (await listLoans(getDb(), actor, { q: text, status: 'OPEN', pageSize: 20 })).rows.filter((r) => r.type === 'GOLD') : [];
  return (
    <div className="space-y-4">
      <form method="get" action={action} className="flex flex-wrap items-end gap-2" role="search">
        <div className="min-w-60 flex-1">
          <Field label={t('search')} htmlFor="find-q">
            <Input id="find-q" name="q" defaultValue={text} autoComplete="off" />
          </Field>
        </div>
        <Button type="submit" variant="secondary">{t('searchButton')}</Button>
      </form>
      {text && rows.length === 0 && <p className="text-sm text-muted">{t('none', { q: text })}</p>}
      {rows.length > 0 && (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface" aria-label={t('results')}>
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <div>
                <p className="font-medium tabular-nums">{r.subHead}</p>
                <p className="text-sm text-muted">{r.customerName} · {r.customerCid}{r.loanDate ? ` · ${dayLabel(r.loanDate)}` : ''}</p>
              </div>
              <Link href={path(r.id)} className={buttonClass('secondary')}>
                {linkLabel === 'close' ? t('open', { subHead: r.subHead }) : tp('open', { subHead: r.subHead })}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
