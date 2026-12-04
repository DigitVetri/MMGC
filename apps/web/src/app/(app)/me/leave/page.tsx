// Stage 9 · C: /me/leave — balances, apply from the phone, my requests (cancel before they start), and leave to decide.
import { getTranslations } from 'next-intl/server';
import { todayIST } from '@mmgc/domain';
import { leaveToDecide, myLeave } from '@mmgc/hrms';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ApplyLeaveForm, CancelLeaveForm, DecideLeaveForm } from '../../hr/leave/forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';

export default async function MyLeavePage() {
  const user = await requireUser({ permission: 'attendance.self' });
  const t = await getTranslations('hr.leave');
  const db = getDb();
  const [mine, toDecide] = await Promise.all([myLeave(db, user.actor), leaveToDecide(db, user.actor)]);
  const today = todayIST();
  const name = (code: string) => mine?.types.find((x) => x.code === code)?.name ?? code;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t('myTitle')} subtitle={t('mySubtitle')} />
      {toDecide.length > 0 && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('toDecide')}</h2>
          <ul className="divide-y divide-line text-sm">
            {toDecide.map((r) => (
              <li key={r.id} className="space-y-1 py-2">
                <p>{r.full_name} ({r.code}) · {name(r.type_code)} · {r.from_date}{r.to_date !== r.from_date ? ` → ${r.to_date}` : ''} · {t('daysN', { n: String(r.units / 2) })} · {r.reason}</p>
                <DecideLeaveForm requestId={r.id} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {!mine ? <p className="text-sm text-muted">{t('notLinked')}</p> : (
        <>
          <section className={card}>
            <h2 className="text-base font-semibold">{t('balances')}</h2>
            {mine.types.length === 0 ? <p className="text-sm text-muted">{t('noTypes')}</p> : (
              <p className="flex flex-wrap gap-2">{mine.types.map((x) => <Badge key={x.code} tone="navy">{x.name}: {(mine.balances[x.code] ?? 0) / 2}</Badge>)}</p>
            )}
            {mine.types.length > 0 && <ApplyLeaveForm types={mine.types.map((x) => ({ code: x.code, name: x.name }))} today={today} />}
          </section>
          <section className={card}>
            <h2 className="text-base font-semibold">{t('myRequests')}</h2>
            <ul className="divide-y divide-line text-sm">
              {mine.requests.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>{name(r.typeCode)} · {r.fromDate}{r.toDate !== r.fromDate ? ` → ${r.toDate}` : ''} · {t('daysN', { n: String(r.units / 2) })}{r.decisionNote ? ` · ${r.decisionNote}` : ''}</span>
                  <span className="flex items-center gap-2">
                    <Badge tone={r.status === 'APPROVED' ? 'ok' : r.status === 'PENDING' ? 'warn' : 'neutral'}>{t(`status.${r.status}`)}</Badge>
                    {(r.status === 'PENDING' || r.status === 'APPROVED') && r.fromDate > today && <CancelLeaveForm requestId={r.id} />}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
