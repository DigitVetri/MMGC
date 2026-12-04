// Stage 8 · D: /accounts/journals — transfers, adjustments and journals: prepared with a reason and a document, posted by a
// second Accounts person; above the MD's limit the OH approves too.
import { getTranslations } from 'next-intl/server';
import { formatINR, todayIST } from '@mmgc/domain';
import { journalAccounts, listJournals } from '@mmgc/ledger';
import { can, listBranches } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { DecideJournalForm, PrepareJournalForm } from '../expenses/forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const TONE = { PREPARED: 'warn', CHECKED: 'navy', POSTED: 'ok', REJECTED: 'danger' } as const;

export default async function JournalsPage() {
  const user = await requireUser({ permission: 'journals.view' });
  const t = await getTranslations('expenses.journals');
  const db = getDb();
  const [rows, accounts, branches] = await Promise.all([listJournals(db, user.actor), journalAccounts(db), listBranches(db, { activeOnly: true })]);
  const me = user.actor.staffId;
  const canAct = (r: (typeof rows)[number]) => can(user.actor, 'journals.check') && r.prepared_by !== me
    && ((r.status === 'PREPARED' && user.actor.roles.includes('ACCOUNTS')) || (r.status === 'CHECKED' && user.actor.roles.includes('OH')));
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {can(user.actor, 'journals.prepare') && (
        <section className={card}><h2 className="text-base font-semibold">{t('new')}</h2>
          <PrepareJournalForm accounts={accounts.map((a) => ({ id: a.id, name: a.name }))} branches={branches.map((b) => ({ id: b.id, name: b.name }))} today={todayIST()} />
        </section>
      )}
      <section className={card}>
        <ul className="divide-y divide-line text-sm">
          {rows.length === 0 && <li className="py-2 text-muted">{t('none')}</li>}
          {rows.map((r) => (
            <li key={r.id} className="space-y-2 py-2">
              <p className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{t(`kinds.${r.kind}`)} · {r.business_date} · {r.branch} · <span className="tabular-nums">{formatINR(BigInt(r.total))}</span></span>
                <Badge tone={TONE[r.status as keyof typeof TONE]}>{t(`status.${r.status}`)}</Badge>
              </p>
              <ul className="text-xs">{(r.lines ?? []).map((l, i) => <li key={i}>{l.side === 'DR' ? t('dr') : t('cr')} · {l.account} · {formatINR(BigInt(l.amount))}</li>)}</ul>
              <p className="text-xs text-muted">{r.reason} · <a className="underline" href={`/accounts/files?journal=${r.id}`} target="_blank" rel="noreferrer">{t('document')}</a> · {t('by', { prep: r.preparer, check: r.checker ?? '—', oh: r.oh ?? '—' })}{r.needs_oh && <> · {t('needsOh')}</>}</p>
              {r.reject_reason && <p className="text-xs text-danger">{r.reject_reason}</p>}
              {canAct(r) && <DecideJournalForm journalId={r.id} label={r.status === 'CHECKED' ? t('approveOh') : r.needs_oh ? t('check') : t('checkPost')} />}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
