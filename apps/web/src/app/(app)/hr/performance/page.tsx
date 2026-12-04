// Stage 9 · E: /hr/performance — everyone's month, measured from real work (heads and HR).
import { getTranslations } from 'next-intl/server';
import { addDays, todayIST } from '@mmgc/domain';
import { performanceForMonth } from '@mmgc/hrms';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function PerformancePage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await requireUser({ permission: 'performance.view' });
  const t = await getTranslations('hr.incentives');
  const q = (await searchParams).month;
  const month = q && /^\d{4}-(0[1-9]|1[0-2])$/.test(q) ? q : todayIST().slice(0, 7);
  const rows = await performanceForMonth(getDb(), user.actor, month);
  const prev = addDays(`${month}-01`, -1).slice(0, 7);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={`${t('perfTitle')} · ${month}`} subtitle={t('perfSubtitle')} actions={<a className="text-sm underline" href={`/hr/performance?month=${prev}`}>{prev}</a>} />
      <section className="rounded-xl border border-line bg-surface p-4">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted"><th>{t('person')}</th><th className="text-right">{t('raised')}</th><th className="text-right">{t('completed')}</th><th className="text-right">{t('sentBack')}</th><th className="text-right">{t('decisions')}</th><th className="text-right">{t('avgHours')}</th></tr></thead>
          <tbody>
            {rows.filter((r) => r.raised + r.decisions > 0).map((r) => (
              <tr key={r.staffId} className="border-b border-line"><td className="py-1">{r.name}</td><td className="text-right">{r.raised}</td><td className="text-right">{r.completed}</td><td className="text-right">{r.sentBack}</td><td className="text-right">{r.decisions}</td><td className="text-right">{r.avgHours ?? '—'}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
