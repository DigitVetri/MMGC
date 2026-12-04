// Stage 8 · B: /accounts/bank — each bank and IPM account: book balance, the last statement, lines left to match.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { bankAccountsOverview } from '@mmgc/ledger';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function BankPage() {
  const user = await requireUser({ permission: 'bank.view' });
  const t = await getTranslations('bank');
  const rows = await bankAccountsOverview(getDb(), user.actor);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {rows.length === 0 && <p className="text-sm text-muted">{t('none')}</p>}
      <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
            <Link className="font-medium underline" href={`/accounts/bank/${r.id}`}>{r.name}</Link>
            <span className="text-muted">{t('book', { amount: formatINR(BigInt(r.book)) })} · {r.last_to ? t('lastStatement', { date: r.last_to, amount: formatINR(BigInt(r.last_closing!)) }) : t('noStatement')}</span>
            <span className="flex gap-2">
              {r.unmatched > 0 ? <Badge tone="warn">{t('unmatchedCount', { n: r.unmatched })}</Badge> : r.last_to && <Badge tone="ok">{t('allMatched')}</Badge>}
              {r.proposed > 0 && <Badge tone="navy">{t('proposedCount', { n: r.proposed })}</Badge>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
