// Stage 8 · C: one branch day — only what does not match needs attention; count, witness, explain, sign; an MD reopens.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { dayCloseDetail } from '@mmgc/ledger';
import { can } from '@mmgc/platform';
import { Alert, Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CashCountForm, ExplainForm, ReopenForm, SignForm, WitnessForm } from '../forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const TONE = { OK: 'ok', DIFFERENCE: 'warn', PENDING: 'neutral', BLOCKING: 'danger' } as const;
const inr = (p: string | null) => (p === null ? '—' : formatINR(BigInt(p)));

export default async function CloseDayPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'close.view' });
  const t = await getTranslations('close');
  const { id } = await params;
  const d = await dayCloseDetail(getDb(), user.actor, id);
  const c = d.close;
  const open = c.status === 'PREPARED';
  const mayCount = open && can(user.actor, 'close.count');
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('dayTitle', { date: c.businessDate, branch: d.branchName })} subtitle={t('dayStatus', { status: t(`status.${c.status}`), version: c.version })} />
      <p className="text-sm"><Link className="underline" href="/accounts/close">{t('back')}</Link></p>
      {c.status === 'REOPENED' && <Alert tone="danger">{t('reopenedNote', { reason: c.reopenReason ?? '' })}</Alert>}
      <section className={card}>
        <h2 className="text-base font-semibold">{t('checks')}</h2>
        <ul className="divide-y divide-line text-sm">
          {d.checks.map((k) => {
            const latest = d.counts.find((n) => k.code === `CASH:${n.account_id}`);
            return (
              <li key={k.code} className="space-y-2 py-2">
                <p className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{k.kind === 'CASH' ? k.label : t(`check.${k.kind}`)}</span>
                  <Badge tone={TONE[k.state as keyof typeof TONE] ?? 'neutral'}>{t(`state.${k.state}`)}</Badge>
                </p>
                {k.kind === 'CASH' && <p className="text-xs text-muted">{k.foundPaise === null ? t('bookHidden') : t('cashFigures', { book: inr(k.bookPaise), found: inr(k.foundPaise), diff: inr(k.differencePaise) })}</p>}
                {k.kind === 'PAYOUTS_WAITING' && k.state !== 'OK' && <p className="text-xs text-muted">{t('payoutsWaiting', { n: k.detail ?? '0', amount: inr(k.foundPaise) })}</p>}
                {k.kind === 'SUSPENSE' && k.state !== 'OK' && <p className="text-xs text-muted">{t('suspense', { amount: inr(k.bookPaise) })}</p>}
                {latest && <p className="text-xs text-muted">{t('countBy', { name: latest.counter, total: inr(latest.total) })} {latest.witness ? t('witnessBy', { name: latest.witness }) : t('notWitnessed')}</p>}
                {d.explanations.filter((x) => x.code === k.code).map((x, i) => <p key={i} className="text-xs">“{x.note}” — {x.by}{x.clears_by && <> · {t('clearsByShort', { date: x.clears_by })}</>}</p>)}
                {mayCount && k.kind === 'CASH' && <CashCountForm closeId={c.id} accountId={k.code.slice(5)} />}
                {mayCount && latest && !latest.witness && latest.counted_by !== user.actor.staffId && <WitnessForm closeId={c.id} countId={latest.id} />}
                {open && k.state === 'DIFFERENCE' && <ExplainForm closeId={c.id} code={k.code} />}
              </li>
            );
          })}
        </ul>
      </section>
      <section className={card}>
        <h2 className="text-base font-semibold">{t('signatures')}</h2>
        <p className="text-sm">{t('accountsHead')}: {c.accountsSignedAt ? c.accountsSignedAt.toISOString().slice(0, 16).replace('T', ' ') : t('notYet')} · {t('oh')}: {c.ohSignedAt ? c.ohSignedAt.toISOString().slice(0, 16).replace('T', ' ') : t('notYet')}</p>
        {open && d.blockers.length > 0 && <ul className="list-disc pl-5 text-sm text-danger">{d.blockers.map((b) => <li key={b}>{b}</li>)}</ul>}
        {can(user.actor, 'close.sign') && open && d.blockers.length === 0 && <SignForm closeId={c.id} label={t('signAccounts')} />}
        {can(user.actor, 'close.sign') && c.status === 'ACCOUNTS_SIGNED' && user.actor.roles.includes('OH') && <SignForm closeId={c.id} label={t('signOh')} />}
        {c.status === 'LOCKED' && <p className="text-sm text-muted">{t('lockedNote')}</p>}
        {c.status === 'LOCKED' && can(user.actor, 'close.reopen') && <ReopenForm closeId={c.id} />}
      </section>
    </div>
  );
}
