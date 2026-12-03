// Owner: Stage 6 track D. /collection/reminders — today's WhatsApp reminders (PDF §10.1 steps 2–3): the message in the
// customer's language, the amount and its break-up; Send opens WhatsApp, then mark it sent. Carried ones first.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { reminderQueue } from '@mmgc/collection';
import { can } from '@mmgc/platform';
import { Alert, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { BuildNowButton, ReminderCards } from './forms';

export const dynamic = 'force-dynamic';
const chip = 'inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-sm';
const WORDS: Record<string, string> = { INTEREST: 'interest', PENAL: 'penal', PRINCIPAL: 'principal', FEES: 'charges' };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const user = await requireUser({ permission: 'reminders.view' });
  const t = await getTranslations('reminders');
  const sp = await searchParams;
  const tab = sp.tab === 'DONE' ? 'DONE' : 'TODO';
  const q = await reminderQueue(getDb(), user.actor, { tab });
  const links = [
    can(user.actor, 'templates.edit') || can(user.actor, 'templates.approve') ? <Link key="t" href="/collection/templates" className={buttonClass('secondary')}>{t('links.templates')}</Link> : null,
    <Link key="h" href="/collection/holidays" className={buttonClass('secondary')}>{t('links.holidays')}</Link>,
  ];
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle', { date: q.date })} actions={<div className="flex flex-wrap gap-2">{links}</div>} />
      {q.upiMissing && <Alert tone="warn">{t('queue.upiMissing')}</Alert>}
      {can(user.actor, 'collection.view.all') && <BuildNowButton />}
      <nav className="flex gap-2" aria-label={t('queue.tabs')}>
        <Link href="/collection/reminders" className={chip} aria-current={tab === 'TODO' ? 'page' : undefined}>{t('queue.todo', { count: q.counts.todo })}</Link>
        <Link href="/collection/reminders?tab=DONE" className={chip} aria-current={tab === 'DONE' ? 'page' : undefined}>{t('queue.done', { count: q.counts.done })}</Link>
      </nav>
      <ReminderCards
        canSend={can(user.actor, 'reminders.send')}
        showCollector={can(user.actor, 'collection.view.all')}
        rows={q.rows.map((r) => ({
          id: r.id, customerId: r.customerId, customerName: r.customerName, customerCid: r.customerCid, mobile: r.mobile, kinds: r.kinds, loans: r.loans,
          amount: formatINR(r.amountPaise), breakup: r.breakup.map((b) => `${WORDS[b.bucket] ?? b.bucket} ${formatINR(BigInt(b.paise))}`).join(', '),
          message: r.message, callInstead: r.callInstead, collectorName: r.collectorName, carried: r.carried, status: r.status, skipReason: r.skipReason,
        }))}
      />
    </div>
  );
}
