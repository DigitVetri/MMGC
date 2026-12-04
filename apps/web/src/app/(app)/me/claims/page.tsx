// Stage 9 · F: /me/claims — ask for an advance, claim an expense, and follow both.
import { getTranslations } from 'next-intl/server';
import { formatINR, todayIST } from '@mmgc/domain';
import { myAdvances, myClaims } from '@mmgc/hrms';
import { getSetting } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { RequestAdvanceForm, SubmitClaimForm } from '../../hr/advances/forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const inr = (p: string | bigint) => formatINR(BigInt(p), { paise: 'always' });

export default async function MyClaimsPage() {
  const user = await requireUser({ permission: 'attendance.self' });
  const t = await getTranslations('hr.money');
  const db = getDb();
  const [adv, claims, limits, rules] = await Promise.all([myAdvances(db, user.actor), myClaims(db, user.actor), getSetting(db, 'staffLoans.limits'), getSetting(db, 'expenses.claims')]);
  if (!adv) return <div className="mx-auto max-w-3xl space-y-4"><PageHeader title={t('myTitle')} /><p className="text-sm text-muted">{t('noRecord')}</p></div>;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t('myTitle')} subtitle={t('mySubtitle')} />
      <section className={card}>
        <h2 className="font-semibold">{t('claim')}</h2>
        {rules ? <SubmitClaimForm categories={rules.categories} today={todayIST()} /> : <p className="text-sm text-muted">{t('noRules')}</p>}
        <ul className="text-sm">{claims.map((c) => <li key={c.id} className="flex justify-between border-b border-line py-1"><span>{c.spent_on} · {c.category} · {c.note}{c.bill_no ? ` · ${c.bill_no}` : ''}</span><span>{inr(c.amount)} · {c.status}{c.paid_in ? ` · ${t('paidIn', { month: c.paid_in })}` : ''}{c.decided_note ? ` · ${c.decided_note}` : ''}</span></li>)}</ul>
      </section>
      <section className={card}>
        <h2 className="font-semibold">{t('advance')}</h2>
        {adv.leftPaise > 0n && <p className="text-sm">{t('left', { amount: inr(adv.leftPaise) })}</p>}
        {limits ? <RequestAdvanceForm maxMonths={limits.maxMonths} /> : <p className="text-sm text-muted">{t('noRules')}</p>}
        <ul className="text-sm">{adv.rows.map((a) => <li key={a.id} className="flex justify-between border-b border-line py-1"><span>{a.reason} · {a.months}</span><span>{inr(a.amount)} · {a.status}{a.decided_note ? ` · ${a.decided_note}` : ''}</span></li>)}</ul>
      </section>
    </div>
  );
}
