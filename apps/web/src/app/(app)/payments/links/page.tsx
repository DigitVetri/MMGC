// Stage 11 · A: /payments/links — make a UPI payment link for a loan; open links can be cancelled with a reason.
import { getFormatter, getTranslations } from 'next-intl/server';
import { getPaymentGateway, listPaymentLinks } from '@mmgc/lending';
import { getSetting } from '@mmgc/platform';
import { Alert, Money, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CancelLinkForm, CreateLinkForm } from './forms';

export const dynamic = 'force-dynamic';

export default async function PaymentLinksPage() {
  const user = await requireUser({ permission: 'paymentLinks.create' });
  const t = await getTranslations('online');
  const format = await getFormatter();
  const db = getDb();
  const [rules, links] = await Promise.all([getSetting(db, 'onlinePayments.links'), listPaymentLinks(db, user.actor)]);
  const gw = getPaymentGateway();
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('linksTitle')} subtitle={t('linksSubtitle')} />
      {!rules && <Alert tone="warn">{t('rulesUnset')}</Alert>}
      {!gw && <Alert tone="warn">{t('noGateway')}</Alert>}
      {rules && gw && <section className="rounded-xl border border-line bg-surface p-4"><CreateLinkForm staffEnters={rules.amount === 'STAFF_ENTERS'} /></section>}
      {links.length === 0 ? <p className="text-sm text-muted">{t('noLinks')}</p> : (
        <ul className="space-y-2">
          {links.map((l) => (
            <li key={l.id} className="space-y-1 rounded-xl border border-line bg-surface p-3 text-sm">
              <div className="flex flex-wrap justify-between gap-2">
                <span><a className="underline" href={`/loans/${l.loanId}`}>{l.subHead}</a> · {l.cid} · <Money paise={l.amountPaise} /></span>
                <span className="text-xs text-muted">{t(`link_${l.status}`)} · {t('until', { date: format.dateTime(l.expiresAt, { dateStyle: 'medium' }) })}</span>
              </div>
              <p className="break-all text-xs">{l.shortUrl}</p>
              {l.cancelReason && <p className="text-xs text-muted">{l.cancelReason}</p>}
              {l.status === 'ACTIVE' && (l.createdBy === user.actor.staffId || user.actor.roles.some((r) => r === 'OH' || r === 'MD')) && <CancelLinkForm id={l.id} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
