// Stage 8 · B: one bank account — import a statement, match what is left (one proposes, another confirms), post charges.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { bankAccountDetail, matchCandidates } from '@mmgc/ledger';
import { can, listBranches } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ConfirmMatchForm, ImportStatementForm, PostLineForm, ProposeMatchForm } from '../forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';

export default async function BankAccountPage({ params }: { params: Promise<{ accountId: string }> }) {
  const user = await requireUser({ permission: 'bank.view' });
  const t = await getTranslations('bank');
  const { accountId } = await params;
  const db = getDb();
  const d = await bankAccountDetail(db, user.actor, accountId);
  const mayAct = can(user.actor, 'bank.reconcile');
  const branches = mayAct ? (await listBranches(db, { activeOnly: true })).map((b) => ({ id: b.id, name: b.name })) : [];
  const candidates = mayAct ? await Promise.all(d.unmatched.slice(0, 50).map((l) => matchCandidates(db, user.actor, l.id))) : [];
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={d.account.name} subtitle={t('detailSubtitle')} />
      <p className="text-sm"><Link className="underline" href="/accounts/bank">{t('back')}</Link></p>
      {mayAct && <section className={card}><h2 className="text-base font-semibold">{t('importTitle')}</h2><ImportStatementForm accountId={accountId} last={d.lastMapping} /></section>}
      {d.proposed.length > 0 && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('proposedTitle')}</h2>
          <ul className="divide-y divide-line text-sm">
            {d.proposed.map((m) => (
              <li key={m.id} className="space-y-2 py-2">
                <p>{m.date} · {m.description} · <span className="tabular-nums">{formatINR(BigInt(m.amount))}</span> ↔ {m.narration}</p>
                <p className="text-xs text-muted">{t('proposedBy', { name: m.proposer })}</p>
                {mayAct && m.proposed_by !== user.actor.staffId ? <ConfirmMatchForm accountId={accountId} matchId={m.id} /> : <p className="text-xs text-muted">{t('otherConfirms')}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className={card}>
        <h2 className="text-base font-semibold">{t('unmatchedTitle', { n: d.unmatched.length })}</h2>
        {d.unmatched.length === 0 && <p className="text-sm text-muted">{d.imports.length ? t('allMatched') : t('noStatement')}</p>}
        <ul className="divide-y divide-line text-sm">
          {d.unmatched.map((l, i) => (
            <li key={l.id} className="space-y-2 py-2">
              <p className="flex flex-wrap justify-between gap-2"><span>{l.txnDate} · {l.description}{l.reference && <> · <span className="text-muted">{l.reference}</span></>}</span>
                <span className={`tabular-nums font-semibold ${l.amountPaise < 0n ? 'text-danger' : ''}`}>{formatINR(l.amountPaise)}</span></p>
              {mayAct && (
                <div className="space-y-2 pl-2">
                  {(candidates[i] ?? []).map((c) => (
                    <div key={c.entryId} className="flex flex-wrap items-center gap-2 text-xs">
                      <span>{c.date} · {c.narration}{c.reference && <> · {c.reference}</>}</span>
                      {c.sameReference && <Badge tone="ok">{t('sameRef')}</Badge>}
                      <ProposeMatchForm accountId={accountId} lineId={l.id} entryId={c.entryId} label={t('propose')} />
                    </div>
                  ))}
                  {i < 50 && (candidates[i] ?? []).length === 0 && <p className="text-xs text-muted">{t('noCandidates')}</p>}
                  <PostLineForm accountId={accountId} lineId={l.id} moneyIn={l.amountPaise > 0n} branches={branches} />
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
      <section className={card}>
        <h2 className="text-base font-semibold">{t('importsTitle')}</h2>
        <ul className="text-sm">{d.imports.map((s) => <li key={s.id}>{s.fromDate} – {s.toDate} · {s.fileName} · {t('importLine', { lines: s.lineCount, opening: formatINR(s.openingPaise), closing: formatINR(s.closingPaise) })}</li>)}</ul>
      </section>
    </div>
  );
}
