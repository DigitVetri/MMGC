// Stage 9 · B: /hr/attendance — everyone's day (MD, OH, HR), outside-area punches to decide, month lock, branch locations.
import { getTranslations } from 'next-intl/server';
import { addDays, isIsoDate, todayIST } from '@mmgc/domain';
import { teamDay } from '@mmgc/hrms';
import { can } from '@mmgc/platform';
import { sql } from '@mmgc/db';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { BranchLocationForm, DecideOutsideForm, LockMonthForm } from './forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';

export default async function TeamAttendancePage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const user = await requireUser({ permission: 'attendance.team.view' });
  const t = await getTranslations('hr.attendance');
  const db = getDb();
  const sp = await searchParams;
  const date = isIsoDate(sp.date ?? '') ? sp.date! : todayIST();
  let data: Awaited<ReturnType<typeof teamDay>> | null = null; let note: string | null = null;
  try { data = await teamDay(db, user.actor, date); } catch (e) { note = e instanceof Error ? e.message : String(e); }
  const branches = can(user.actor, 'attendance.branchLocation')
    ? ((await db.execute(sql`SELECT id, name, latitude AS lat, longitude AS lng FROM branches WHERE active ORDER BY name`)).rows as { id: string; name: string; lat: number | null; lng: number | null }[]) : [];
  const names = new Map((data?.rows ?? []).map((r) => [r.id, r.full_name]));
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('teamTitle')} subtitle={t('teamSubtitle')} />
      {data && data.outside.length > 0 && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('outside')}</h2>
          <ul className="divide-y divide-line text-sm">
            {data.outside.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{names.get(o.employee_id) ?? ''} · {o.kind} · {new Date(o.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} · {t('metres', { n: String(o.distance_m) })} · {o.outside_reason} · <a className="underline" href={`/hr/files?event=${o.id}`} target="_blank" rel="noreferrer">{t('selfie')}</a></span>
                {o.created_by !== user.actor.staffId && <DecideOutsideForm eventId={o.id} />}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className={card}>
        <form method="get" className="flex flex-wrap items-end gap-3">
          <label className="text-sm">{t('date')}<input className="mt-1 block min-h-11 rounded-md border border-line px-2" type="date" name="date" defaultValue={date} max={todayIST()} /></label>
          <button type="submit" className="min-h-11 rounded-md border border-line px-4 text-sm font-semibold">{t('show')}</button>
        </form>
        {note && <p className="text-sm text-muted">{note}</p>}
        <ul className="divide-y divide-line text-sm">
          {(data?.rows ?? []).map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-1">
              <span>{r.full_name} ({r.code}) · {r.branch} · {r.day.inAt ?? '—'} → {r.day.outAt ?? '—'}</span>
              <span className="flex gap-1">
                {r.day.late && <Badge tone="warn">{t('lateBy', { n: String(r.day.lateMinutes) })}</Badge>}
                {r.day.flags.map((f) => <Badge key={f} tone="neutral">{t(`flags.${f}`)}</Badge>)}
                <Badge tone={r.day.status === 'PRESENT' ? 'ok' : r.day.status === 'ABSENT' || r.day.status === 'INCOMPLETE' ? 'warn' : 'neutral'}>{t(`status.${r.day.status}`)}</Badge>
              </span>
            </li>
          ))}
        </ul>
      </section>
      {(can(user.actor, 'attendance.lock') || branches.length > 0) && (
        <section className={card}>
          {can(user.actor, 'attendance.lock') && <LockMonthForm month={addDays(`${todayIST().slice(0, 7)}-01`, -1).slice(0, 7)} />}
          {branches.length > 0 && <BranchLocationForm branches={branches} />}
        </section>
      )}
    </div>
  );
}
