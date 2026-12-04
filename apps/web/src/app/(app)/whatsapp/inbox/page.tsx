// Stage 11 · D: /whatsapp/inbox — customers' WhatsApp messages for my team (MDs: all). A photo / PDF is filed as the
// customer's document by a person; replies are free text only within 24 hours of the customer's last message.
import { getFormatter, getTranslations } from 'next-intl/server';
import { inboundReplies, whatsappInbox } from '@mmgc/collection';
import { CUSTOMER_UPLOAD_DOCUMENT_TYPES, INBOX_TEAMS, inReplyWindow, type InboxTeam } from '@mmgc/domain';
import { can } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { DoneForm, FileForm, ReplyForm } from './forms';

export const dynamic = 'force-dynamic';
const STATUSES = ['NEW', 'DONE', 'FILED'] as const;

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ status?: string; team?: string }> }) {
  const user = await requireUser({ permission: 'whatsapp.inbox' });
  const t = await getTranslations('whatsapp');
  const format = await getFormatter();
  const sp = await searchParams;
  const status = STATUSES.find((s) => s === sp.status) ?? 'NEW';
  const team = INBOX_TEAMS.find((x) => x === sp.team) as InboxTeam | undefined;
  const db = getDb();
  const rows = await whatsappInbox(db, user.actor, { status, team });
  const replies = await inboundReplies(db, rows.map((r) => r.m.id));
  const now = new Date();
  const q = (o: { status?: string; team?: string }) => `/whatsapp/inbox?status=${o.status ?? status}${(o.team ?? team) ? `&team=${o.team ?? team}` : ''}`;
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('inboxTitle')} subtitle={t('inboxSubtitle')} />
      <nav className="flex flex-wrap gap-3 text-sm" aria-label={t('inboxTitle')}>
        {STATUSES.map((s) => <a key={s} href={q({ status: s })} aria-current={s === status ? 'page' : undefined} className={s === status ? 'font-semibold underline' : 'underline'}>{t(`in_${s}`)}</a>)}
        <span aria-hidden>·</span>
        <a href={`/whatsapp/inbox?status=${status}`} className={!team ? 'font-semibold underline' : 'underline'}>{t('all')}</a>
        {INBOX_TEAMS.map((x) => <a key={x} href={q({ team: x })} aria-current={x === team ? 'page' : undefined} className={x === team ? 'font-semibold underline' : 'underline'}>{t(`team_${x}`)}</a>)}
      </nav>
      {rows.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : (
        <ul className="space-y-3">
          {rows.map(({ m, cid, name }) => (
            <li key={m.id} id={`in-${m.id}`} className="space-y-2 rounded-xl border border-line bg-surface p-4 text-sm">
              <div className="flex flex-wrap justify-between gap-2">
                <span>{cid ? <><a className="underline" href={`/customers/${cid}`}>{cid}</a> · {name}</> : t('unknownSender', { last4: m.fromPhone.slice(-4) })}</span>
                <span className="text-xs text-muted">{t(`team_${m.team}`)} · {m.type} · {format.dateTime(m.receivedAt, { dateStyle: 'medium', timeStyle: 'short' })}</span>
              </div>
              {m.text && <p className="whitespace-pre-line">{m.text}</p>}
              {m.complaintWords && <p className="text-xs font-semibold text-danger">{t('complaintWords')}</p>}
              {m.type !== 'TEXT' && <p className="text-xs text-muted">{m.mediaKey ? t('mediaKept') : m.mediaError ?? t('mediaWaiting')}{m.type === 'AUDIO' ? ` · ${t('noVoiceText')}` : ''}</p>}
              {replies.filter((r) => r.inboundId === m.id).map((r) => <p key={r.id} className="rounded bg-canvas p-2 text-xs">↩ {r.text}</p>)}
              {status === 'NEW' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {(m.type === 'IMAGE' || m.type === 'DOCUMENT') && m.mediaKey && can(user.actor, 'documents.upload') && <FileForm id={m.id} cid={cid} types={CUSTOMER_UPLOAD_DOCUMENT_TYPES} />}
                  {can(user.actor, 'whatsapp.reply') && (inReplyWindow(m.receivedAt, now) ? <ReplyForm id={m.id} /> : <p className="text-xs text-muted">{t('windowClosed')}</p>)}
                  <DoneForm id={m.id} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
