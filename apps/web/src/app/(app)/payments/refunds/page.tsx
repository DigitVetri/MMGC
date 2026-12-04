// Stage 11 · B: /payments/refunds — refunds of payments that are on no loan (prepared by one person, decided by another)
// and the disputes the gateway reported.
import { getFormatter, getTranslations } from 'next-intl/server';
import { listRefunds } from '@mmgc/lending';
import { can } from '@mmgc/platform';
import { Money, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { DecideRefundForm } from './forms';

export const dynamic = 'force-dynamic';

export default async function RefundsPage() {
  const user = await requireUser({ permission: 'onlinePayments.view' });
  const t = await getTranslations('online');
  const format = await getFormatter();
  const { refunds, disputes } = await listRefunds(getDb(), user.actor);
  const canDecide = can(user.actor, 'onlinePayments.refundDecide');
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('refundsTitle')} subtitle={t('refundsSubtitle')} />
      <section className="space-y-2" aria-labelledby="rf-h">
        <h2 id="rf-h" className="font-semibold">{t('refundsTitle')}</h2>
        {refunds.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : refunds.map(({ r, providerPaymentId }) => (
          <div key={r.id} id={`rf-${r.id}`} className="space-y-1 rounded-xl border border-line bg-surface p-3 text-sm">
            <div className="flex flex-wrap justify-between gap-2"><span><Money paise={r.amountPaise} /> · {providerPaymentId}</span><span className="text-xs text-muted">{t(`refund_${r.status}`)} · {format.dateTime(r.createdAt, { dateStyle: 'medium' })}</span></div>
            <p>{r.reason}</p>
            {r.decisionNote && <p className="text-xs text-muted">{r.decisionNote}</p>}
            {r.error && <p className="text-xs text-danger">{r.error}</p>}
            {canDecide && r.status === 'PREPARED' && r.preparedBy !== user.actor.staffId && <DecideRefundForm id={r.id} />}
          </div>
        ))}
      </section>
      <section className="space-y-2" aria-labelledby="dp-h">
        <h2 id="dp-h" className="font-semibold">{t('disputesTitle')}</h2>
        {disputes.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : disputes.map((d) => (
          <div key={d.id} id={`dp-${d.id}`} className="rounded-xl border border-line bg-surface p-3 text-sm">
            <Money paise={d.amountPaise} /> · {d.providerPaymentId} · {d.reasonCode ?? '—'} · <strong>{t(`dispute_${d.status}`)}</strong>
          </div>
        ))}
      </section>
    </div>
  );
}
