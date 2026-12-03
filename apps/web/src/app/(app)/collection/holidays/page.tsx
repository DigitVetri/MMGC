// Owner: Stage 6 track D. /collection/holidays — holidays (a reminder due on one, or on a Sunday, goes the working day
// before) and the stop list (no reminders while on it; "opted out of WhatsApp" means the collector calls instead).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { STOP_REASONS } from '@mmgc/domain';
import { listHolidays, listStops } from '@mmgc/collection';
import { can } from '@mmgc/platform';
import { PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { HolidayForm, LiftStop, RemoveHoliday, StopForm } from '../reminders/forms';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const user = await requireUser({ anyPermission: ['holidays.manage', 'reminders.view', 'reminders.stop'] });
  const t = await getTranslations('reminders');
  const db = getDb();
  const [hs, stops] = await Promise.all([listHolidays(db, user.actor), listStops(db, user.actor)]);
  const manage = can(user.actor, 'holidays.manage');
  const stop = can(user.actor, 'reminders.stop');
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title={t('holidays.title')} subtitle={t('holidays.subtitle')} actions={<Link href="/collection/reminders" className={buttonClass('secondary')}>{t('links.queue')}</Link>} />
      <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <h2 className="font-serif text-lg">{t('holidays.listTitle')}</h2>
        {hs.length === 0 ? <p className="text-sm text-muted">{t('holidays.empty')}</p> : (
          <ul className="divide-y divide-line">
            {hs.map((h) => <li key={h.date} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span><span className="tabular-nums">{h.date}</span> · {h.name}</span>{manage && <RemoveHoliday date={h.date} />}</li>)}
          </ul>
        )}
        {manage && <HolidayForm />}
      </section>
      <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <h2 className="font-serif text-lg">{t('stops.title')}</h2>
        <p className="text-sm text-muted">{t('stops.desc')}</p>
        {stops.length === 0 ? <p className="text-sm text-muted">{t('stops.empty')}</p> : (
          <ul className="divide-y divide-line">
            {stops.map(({ s, name, cid }) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span><Link href={`/customers/${s.customerId}`} className="hover:underline">{name}</Link> · {cid} · {t(`stops.reasons.${s.reason}` as never)}{s.note ? ` — ${s.note}` : ''}</span>
                {stop && <LiftStop id={s.id} />}
              </li>
            ))}
          </ul>
        )}
        {stop && <StopForm reasons={[...STOP_REASONS]} />}
      </section>
    </div>
  );
}
