// Stage 9 · F: /hr/advances — advances to approve (MD) and pay (Accounts, two people); claims to approve (heads).
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { listAdvances, listClaims } from '@mmgc/hrms';
import { sql } from '@mmgc/db';
import { can } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { DecideForm, PayForm } from './forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const inr = (p: string) => formatINR(BigInt(p), { paise: 'always' });

export default async function AdvancesPage() {
  const user = await requireUser({ anyPermission: ['advances.decide', 'advances.pay', 'claims.decide'] });
  const t = await getTranslations('hr.money');
  const db = getDb();
  const seeAdv = can(user.actor, 'advances.decide') || can(user.actor, 'advances.pay');
  const [advances, claims, banks] = await Promise.all([
    seeAdv ? listAdvances(db, user.actor) : Promise.resolve([]), can(user.actor, 'claims.decide') ? listClaims(db, user.actor) : Promise.resolve([]),
    can(user.actor, 'advances.pay') ? db.execute(sql`SELECT id, name FROM ledger_accounts WHERE kind = 'BANK' AND active ORDER BY name`).then((r) => r.rows as { id: string; name: string }[]) : Promise.resolve([]),
  ]);
  const me = user.actor.staffId;
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('hrTitle')} subtitle={t('hrSubtitle')} />
      {seeAdv && (
        <section className={card}>
          <h2 className="font-semibold">{t('advances')}</h2>
          <ul className="space-y-2 text-sm">
            {advances.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
                <span>{a.full_name} <span className="text-xs text-muted">{a.code}</span> · {inr(a.amount)} / {a.months} · {a.reason} · <b>{a.status}</b>{a.decided_note ? ` · ${a.decided_note}` : ''}</span>
                {a.status === 'REQUESTED' && can(user.actor, 'advances.decide') && a.requested_by !== me && <DecideForm id={a.id} kind="advance" />}
                {a.status === 'APPROVED' && can(user.actor, 'advances.pay') && !a.pay_prepared_by && <PayForm id={a.id} idName="id" kind="advance" step="prepare" banks={banks} />}
                {a.status === 'APPROVED' && can(user.actor, 'advances.pay') && a.pay_prepared_by && a.pay_prepared_by !== me && <PayForm id={a.id} idName="id" kind="advance" step="check" banks={[]} />}
              </li>
            ))}
          </ul>
        </section>
      )}
      {can(user.actor, 'claims.decide') && (
        <section className={card}>
          <h2 className="font-semibold">{t('claims')}</h2>
          <ul className="space-y-2 text-sm">
            {claims.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
                <span>{c.full_name} <span className="text-xs text-muted">{c.code}</span> · {c.spent_on} · {c.category} · {inr(c.amount)} · {c.note}{c.bill_no ? ` · ${c.bill_no}` : ''} · <b>{c.status}</b>{c.paid_in ? ` · ${t('paidIn', { month: c.paid_in })}` : ''}</span>
                {c.status === 'SUBMITTED' && c.created_by !== me && <DecideForm id={c.id} kind="claim" />}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
