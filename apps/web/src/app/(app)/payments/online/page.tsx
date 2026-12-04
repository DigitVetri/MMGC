// Stage 11 · A: /payments/online — payments the gateway confirmed: to post (one Accounts tick), to place (no live loan:
// one person places, another posts) and posted.
import { getFormatter, getTranslations } from 'next-intl/server';
import { listGatewayPayments } from '@mmgc/lending';
import { can } from '@mmgc/platform';
import { Money, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { PlaceForm, PostForm, RefundForm } from './forms';

export const dynamic = 'force-dynamic';
const VIEWS = ['AWAITING_CHECK', 'UNMATCHED', 'POSTED'] as const;

export default async function OnlinePaymentsPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const user = await requireUser({ permission: 'onlinePayments.view' });
  const t = await getTranslations('online');
  const format = await getFormatter();
  const sp = await searchParams;
  const view = VIEWS.find((v) => v === sp.view) ?? 'AWAITING_CHECK';
  const rows = await listGatewayPayments(getDb(), user.actor, view);
  const canPost = can(user.actor, 'onlinePayments.post');
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <nav className="flex gap-3 text-sm" aria-label={t('title')}>
        <a href="/payments/refunds" className="underline">{t('refundsTitle')}</a>
        {VIEWS.map((v) => <a key={v} href={`/payments/online?view=${v}`} aria-current={v === view ? 'page' : undefined} className={v === view ? 'font-semibold underline' : 'underline'}>{t(`view_${v}`)}</a>)}
      </nav>
      {rows.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={r.id} id={`gp-${r.id}`} className="space-y-2 rounded-xl border border-line bg-surface p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-semibold"><Money paise={r.amountPaise} /> · {r.method ?? '—'}</span>
                <span className="text-xs text-muted tabular-nums">{r.providerPaymentId} · {format.dateTime(r.capturedAt, { dateStyle: 'medium', timeStyle: 'short' })}</span>
              </div>
              <p className="text-sm">{r.subHead ? t('forLoan', { loan: r.subHead, cid: r.cid ?? '' }) : t('noLoan')}{r.why ? ` — ${r.why}` : ''}</p>
              {r.placeReason && <p className="text-xs text-muted">{t('placedNote', { reason: r.placeReason })}</p>}
              {canPost && view === 'AWAITING_CHECK' && r.placedBy !== user.actor.staffId && <PostForm id={r.id} />}
              {canPost && view === 'AWAITING_CHECK' && r.placedBy === user.actor.staffId && <p className="text-xs text-muted">{t('otherPosts')}</p>}
              {canPost && view === 'UNMATCHED' && <PlaceForm id={r.id} />}
              {view === 'UNMATCHED' && can(user.actor, 'onlinePayments.refund') && <details className="text-sm"><summary className="cursor-pointer">{t('refundInstead')}</summary><RefundForm id={r.id} /></details>}
              {view === 'POSTED' && r.paymentId && <a className="text-sm underline" href={`/payments/${r.paymentId}`}>{t('receipt')}</a>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
