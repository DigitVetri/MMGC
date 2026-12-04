// Stage 9 · E: /hr/incentives — monthly lists with each person's credits; the next step for whoever's turn it is.
import { getTranslations } from 'next-intl/server';
import { addDays, formatINR, todayIST } from '@mmgc/domain';
import { incentiveListLines, listIncentiveLists } from '@mmgc/hrms';
import { can, getSetting } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { AdvanceIncentivesForm, ChangeIncentiveForm, PrepareIncentivesForm } from './forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const inr = (p: string) => formatINR(BigInt(p), { paise: 'always' });

export default async function IncentivesPage() {
  const user = await requireUser({ permission: 'incentives.view' });
  const t = await getTranslations('hr.incentives');
  const db = getDb();
  const [lists, rules] = await Promise.all([listIncentiveLists(db, user.actor), getSetting(db, 'incentives.rules')]);
  const lines = await Promise.all(lists.slice(0, 6).map((l) => incentiveListLines(db, user.actor, l.id)));
  const me = user.actor.staffId;
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {!rules ? <p className="text-sm text-muted">{t('noRules')}</p> : can(user.actor, 'incentives.prepare') && (
        <section className={card}><PrepareIncentivesForm max={addDays(`${todayIST().slice(0, 7)}-01`, -1).slice(0, 7)} /></section>
      )}
      {lists.slice(0, 6).map((l, i) => (
        <section key={l.id} className={card}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{l.month} · {l.status} · {l.people} · {inr(l.total)}</h2>
            {l.status === 'PREPARED' && can(user.actor, 'incentives.review') && l.prepared_by !== me && <AdvanceIncentivesForm listId={l.id} step="review" />}
            {l.status === 'REVIEWED' && can(user.actor, 'incentives.approve') && l.prepared_by !== me && l.reviewed_by !== me && <AdvanceIncentivesForm listId={l.id} step="approve" />}
          </div>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted"><th>{t('person')}</th><th>{t('credits')}</th><th className="text-right">{t('computed')}</th><th className="text-right">{t('amount')}</th></tr></thead>
            <tbody>
              {lines[i]!.map((x) => (
                <tr key={x.id} className="border-b border-line align-top">
                  <td className="py-1">{x.full_name} <span className="text-xs text-muted">{x.code}</span></td>
                  <td className="text-xs text-muted">{x.credits.map((c) => `${c.ref} (${c.source}) ${inr(c.paise)}`).join(' · ')}{x.note ? ` — ${t(x.note as 'CAPPED')}` : ''}</td>
                  <td className="text-right tabular-nums">{inr(x.computed)}</td>
                  <td className="text-right tabular-nums">
                    {inr(x.amount)}{x.change_reason && <div className="text-xs text-muted">{x.change_reason}</div>}
                    {((l.status === 'PREPARED' && can(user.actor, 'incentives.review')) || (l.status === 'REVIEWED' && can(user.actor, 'incentives.approve'))) && <ChangeIncentiveForm lineId={x.id} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}
