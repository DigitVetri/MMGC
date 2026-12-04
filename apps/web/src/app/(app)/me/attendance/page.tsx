// Stage 9 · B: /me/attendance — check in and out with a selfie and the location; this month's days.
import { getTranslations } from 'next-intl/server';
import { todayIST } from '@mmgc/domain';
import { myAttendanceMonth } from '@mmgc/hrms';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { PunchForm } from '../../hr/attendance/forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';

export default async function MyAttendancePage() {
  const user = await requireUser({ permission: 'attendance.self' });
  const t = await getTranslations('hr.attendance');
  const month = todayIST().slice(0, 7);
  let data: Awaited<ReturnType<typeof myAttendanceMonth>> = null; let note: string | null = null;
  try { data = await myAttendanceMonth(getDb(), user.actor, month); } catch (e) { note = e instanceof Error ? e.message : String(e); }
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t('myTitle')} subtitle={t('mySubtitle')} />
      <section className={`${card} grid gap-4 sm:grid-cols-2`}>
        <PunchForm kind="IN" />
        <PunchForm kind="OUT" />
      </section>
      <section className={card}>
        <h2 className="text-base font-semibold">{t('thisMonth')}</h2>
        {note && <p className="text-sm text-muted">{note}</p>}
        {!data && !note && <p className="text-sm text-muted">{t('notLinked')}</p>}
        <ul className="divide-y divide-line text-sm">
          {[...(data?.days ?? [])].reverse().map((d) => (
            <li key={d.date} className="flex flex-wrap items-center justify-between gap-2 py-1">
              <span>{d.date} · {d.inAt ?? '—'} → {d.outAt ?? '—'}{d.workedMinutes ? ` · ${Math.floor(d.workedMinutes / 60)}h ${d.workedMinutes % 60}m` : ''}</span>
              <span className="flex gap-1">
                {d.late && <Badge tone="warn">{t('lateBy', { n: String(d.lateMinutes) })}</Badge>}
                {d.flags.map((f) => <Badge key={f} tone="neutral">{t(`flags.${f}`)}</Badge>)}
                <Badge tone={d.status === 'PRESENT' ? 'ok' : d.status === 'ABSENT' || d.status === 'INCOMPLETE' ? 'warn' : 'neutral'}>{t(`status.${d.status}`)}</Badge>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
