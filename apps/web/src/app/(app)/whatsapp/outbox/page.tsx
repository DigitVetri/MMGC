// Stage 11 · C: /whatsapp/outbox — every WhatsApp message: sent by the API (with its status), handed to staff (wa.me —
// the reminder stays in the collector's queue) with the reason, or skipped. Consent is recorded here too.
import { getFormatter, getTranslations } from 'next-intl/server';
import { whatsappOutbox } from '@mmgc/collection';
import { can } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ConsentForm } from '../forms';

export const dynamic = 'force-dynamic';
const STATUSES = ['QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'FALLBACK', 'SKIPPED'] as const;

export default async function OutboxPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const user = await requireUser({ permission: 'whatsapp.view' });
  const t = await getTranslations('whatsapp');
  const format = await getFormatter();
  const sp = await searchParams;
  const status = STATUSES.find((s) => s === sp.status);
  const rows = await whatsappOutbox(getDb(), user.actor, status);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={<a className="text-sm underline" href="/whatsapp/templates">{t('templatesTitle')}</a>} />
      <nav className="flex flex-wrap gap-3 text-sm" aria-label={t('title')}>
        <a href="/whatsapp/outbox" aria-current={!status ? 'page' : undefined} className={!status ? 'font-semibold underline' : 'underline'}>{t('all')}</a>
        {STATUSES.map((s) => <a key={s} href={`/whatsapp/outbox?status=${s}`} aria-current={s === status ? 'page' : undefined} className={s === status ? 'font-semibold underline' : 'underline'}>{t(`status_${s}`)}</a>)}
      </nav>
      {rows.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : (
        <ul className="space-y-2">
          {rows.map((m) => (
            <li key={m.id} id={`wa-${m.id}`} className="space-y-1 rounded-xl border border-line bg-surface p-3 text-sm">
              <div className="flex flex-wrap justify-between gap-2">
                <span><a className="underline" href={`/customers/${m.cid}`}>{m.cid}</a> · {m.name} · {m.kind} · {m.language}</span>
                <span className="text-xs text-muted"><strong>{t(`status_${m.status}`)}</strong> · {format.dateTime(m.sentAt ?? m.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</span>
              </div>
              <p className="whitespace-pre-line">{m.body}</p>
              {m.reason && <p className="text-xs text-muted">{m.reason}</p>}
            </li>
          ))}
        </ul>
      )}
      {can(user.actor, 'whatsapp.consent') && (
        <section className="space-y-2 rounded-xl border border-line bg-surface p-4" aria-labelledby="wc-h">
          <h2 id="wc-h" className="font-semibold">{t('consentTitle')}</h2>
          <p className="text-sm text-muted">{t('consentIntro')}</p>
          <ConsentForm />
        </section>
      )}
    </div>
  );
}
