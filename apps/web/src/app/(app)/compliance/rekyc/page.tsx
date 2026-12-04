// Stage 8 · F: /compliance/rekyc — risk levels and re-KYC due dates (Compliance acts; MD and OH see), and deceased borrowers
// (front staff report, the OH confirms; reminders stop on confirmation).
import { getTranslations } from 'next-intl/server';
import { todayIST } from '@mmgc/domain';
import { listCustomerDeaths, rekycList } from '@mmgc/kyc';
import { can } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ConfirmDeathForm, RekycForm, ReportDeathForm, SetRiskForm } from './forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';

export default async function RekycPage() {
  const user = await requireUser({ anyPermission: ['kyc.rekyc.view', 'deceased.report'] });
  const mayView = can(user.actor, 'kyc.rekyc.view');
  const mayReport = can(user.actor, 'deceased.report');
  const t = await getTranslations('compliance.rekyc');
  const db = getDb();
  const today = todayIST();
  const list = mayView ? await rekycList(db, user.actor) : null;
  const deaths = mayView ? await listCustomerDeaths(db, user.actor) : [];
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {list && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('due')}</h2>
          <p className="text-xs text-muted">{t('withoutRisk', { n: list.withoutRisk })}</p>
          {can(user.actor, 'kyc.risk') && <SetRiskForm />}
          <ul className="divide-y divide-line text-sm">
            {list.rows.map((r) => (
              <li key={r.customer_id} className="space-y-1 py-2">
                <p className="flex flex-wrap items-center justify-between gap-2">
                  <span>{r.name} ({r.cid}) · {t(`levels.${r.risk_level}`)} · {t('lastKyc', { date: r.kyc_date })}</span>
                  <Badge tone={r.next_due_date < today ? 'danger' : 'neutral'}>{t('dueOn', { date: r.next_due_date })}</Badge>
                </p>
                {can(user.actor, 'kyc.risk') && <RekycForm customerId={r.customer_id} />}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className={card}>
        <h2 className="text-base font-semibold">{t('deceased')}</h2>
        {mayReport && <ReportDeathForm today={today} />}
        <ul className="divide-y divide-line text-sm">
          {deaths.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{d.name} ({d.cid}) · {t('diedOnShort', { date: d.died_on })} · {d.note} · {t('reportedBy', { name: d.reporter })}</span>
              {d.confirmer ? <Badge tone="neutral">{t('confirmedBy', { name: d.confirmer })}</Badge>
                : can(user.actor, 'deceased.confirm') && d.reported_by !== user.actor.staffId ? <ConfirmDeathForm deathId={d.id} /> : <Badge tone="warn">{t('toConfirm')}</Badge>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
