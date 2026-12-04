// Stage 8 · E: /accounts/tds — TDS deducted from vendor payments, with each financial-year quarter's total.
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { tdsRegister } from '@mmgc/ledger';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function TdsPage() {
  const user = await requireUser({ permission: 'tds.view' });
  const t = await getTranslations('expenses.tds');
  const rows = await tdsRegister(getDb(), user.actor);
  const byQ = new Map<string, bigint>();
  for (const r of rows) byQ.set(r.quarter, (byQ.get(r.quarter) ?? 0n) + BigInt(r.tds));
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <p className="text-sm">{[...byQ].map(([q, v]) => t('quarterTotal', { q, amount: formatINR(v) })).join(' · ') || t('none')}</p>
      <table className="w-full rounded-xl border border-line bg-surface text-sm">
        <thead><tr className="text-left text-muted"><th className="p-2">{t('date')}</th><th className="p-2">{t('vendor')}</th><th className="p-2">PAN</th><th className="p-2">{t('section')}</th><th className="p-2 text-right">{t('paid')}</th><th className="p-2 text-right">{t('tds')}</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-line"><td className="p-2">{r.paid_at} ({r.quarter})</td><td className="p-2">{r.vendor}</td><td className="p-2">{r.pan ?? t('noPan')}</td><td className="p-2">{r.section}</td>
              <td className="p-2 text-right tabular-nums">{formatINR(BigInt(r.amount))}</td><td className="p-2 text-right tabular-nums">{formatINR(BigInt(r.tds))}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
