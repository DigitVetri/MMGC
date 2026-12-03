// Stage 6 · A (Customer 360 slot): the customer's LTV across all live gold loans and the worst loan's, from the latest
// revaluations. For risk.view holders; nothing until a loan is revalued.
import { getTranslations } from 'next-intl/server';
import { formatBps } from '@mmgc/domain';
import { riskSettings, worstLtvForCustomer } from '@mmgc/collection';
import { can, type Actor } from '@mmgc/platform';
import { BandBadge } from './band-badge';
import { getDb } from '@/server/db';

export async function CustomerRiskLine({ actor, customerId }: { actor: Actor; customerId: string }) {
  if (!can(actor, 'risk.view')) return null;
  const db = getDb();
  const [w, settings] = await Promise.all([worstLtvForCustomer(db, actor, customerId), riskSettings(db)]);
  if (!w) return null;
  const t = await getTranslations('risk');
  return (
    <p className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
      <span>{t('customer.ltv', { ltv: w.customerLtvBps === null ? '—' : formatBps(w.customerLtvBps) })}</span>
      {w.worstLoanNo && w.worstLtvBps !== null && <span className="text-muted">{t('customer.worst', { loanNo: w.worstLoanNo, ltv: formatBps(w.worstLtvBps) })}</span>}
      <BandBadge band={w.band} labels={settings.bands?.labels ?? null} />
    </p>
  );
}
