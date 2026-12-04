// Stage 9 · E: /me/incentive — the signed-in person's incentive (estimate until approved, then final) and their own work.
import { getTranslations } from 'next-intl/server';
import { addDays, formatINR, todayIST } from '@mmgc/domain';
import { myIncentive, myPerformance } from '@mmgc/hrms';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';
const card = 'space-y-2 rounded-xl border border-line bg-surface p-4';

export default async function MyIncentivePage() {
  const user = await requireUser({ permission: 'attendance.self' });
  const t = await getTranslations('hr.incentives');
  const db = getDb();
  const now = todayIST().slice(0, 7);
  const months = [now, addDays(`${now}-01`, -1).slice(0, 7)];
  const data = await Promise.all(months.map(async (m) => ({ m, inc: await myIncentive(db, user.actor, m), perf: await myPerformance(db, user.actor, m) })));
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t('myTitle')} subtitle={t('mySubtitle')} />
      {data.map(({ m, inc, perf }) => (
        <section key={m} className={card}>
          <h2 className="font-semibold">{m}</h2>
          {inc && (
            <div className="text-sm">
              <p className="flex justify-between"><span>{inc.final ? t('final') : t('estimate')}</span><span className="font-semibold tabular-nums">{formatINR(inc.totalPaise, { paise: 'always' })}</span></p>
              {inc.changeReason && <p className="text-xs text-muted">{t('changedBy', { reason: inc.changeReason })}</p>}
              {inc.note && <p className="text-xs text-muted">{t(inc.note)}</p>}
              {inc.lines.length === 0 ? <p className="text-xs text-muted">{t('noCredits')}</p> : (
                <ul className="text-xs text-muted">{inc.lines.map((l, i) => <li key={i}>{l.ref} · {l.source} · {formatINR(l.paise, { paise: 'always' })}</li>)}</ul>
              )}
            </div>
          )}
          {perf && (
            <dl className="grid grid-cols-5 gap-2 text-center text-xs">
              {([['raised', perf.raised], ['completed', perf.completed], ['sentBack', perf.sentBack], ['decisions', perf.decisions], ['avgHours', perf.avgHours ?? '—']] as const).map(([k, v]) => (
                <div key={k}><dt className="text-muted">{t(k)}</dt><dd className="text-base font-semibold">{v}</dd></div>
              ))}
            </dl>
          )}
        </section>
      ))}
    </div>
  );
}
