// Owner: Stage 6 track B. /collection — the morning list (PDF §10.1 step 5): a collector sees their own; MD, OH and the
// collection head choose a collector, the pool or everyone. Sorted by risk; yesterday's undone first.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { addDays, formatBps, formatINR } from '@mmgc/domain';
import { collectionList, listCollectors, outcomeChoices, riskSettings } from '@mmgc/collection';
import { can, getSetting } from '@mmgc/platform';
import { Alert, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ListCards } from './list-cards';

export const dynamic = 'force-dynamic';

const chip = 'inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-sm';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function Page({ searchParams }: { searchParams: Promise<{ who?: string; tab?: string; carried?: string }> }) {
  const user = await requireUser({ anyPermission: ['collection.view.own', 'collection.view.all'] });
  const t = await getTranslations('collection');
  const db = getDb();
  const sp = await searchParams;
  const who = sp.who === 'POOL' || sp.who === 'ALL' || (sp.who && UUID.test(sp.who)) ? sp.who : undefined;
  const tab = sp.tab === 'DONE' ? 'DONE' : 'TODO';
  const [list, risk] = await Promise.all([collectionList(db, user.actor, { who, tab, carried: sp.carried === '1' || undefined }), riskSettings(db)]);
  const collectors = list.manager ? await listCollectors(db, user.actor) : [];
  const log = can(user.actor, 'collection.log')
    ? { outcomes: await outcomeChoices(db), today: list.date, maxDate: addDays(list.date, (await getSetting(db, 'collection.promises')).maxDaysAhead) }
    : null;
  const href = (o: { who?: string; tab?: string }) => {
    const p = new URLSearchParams();
    const w = o.who ?? who;
    if (w) p.set('who', w);
    if ((o.tab ?? tab) === 'DONE') p.set('tab', 'DONE');
    const s = p.toString();
    return s ? `/collection?${s}` : '/collection';
  };
  const current = who ?? 'ALL';
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader
        title={t('title')} subtitle={t('subtitle', { date: list.date })}
        actions={list.canAssign ? <Link href="/collection/assign" className={buttonClass('secondary')}>{t('assign.open')}</Link> : undefined}
      />
      {!list.built && <Alert tone="info">{t('list.notBuilt')}</Alert>}
      {list.manager && (
        <nav className="flex flex-wrap gap-2" aria-label={t('list.whose')}>
          <Link href={href({ who: 'ALL' })} className={chip} aria-current={current === 'ALL' ? 'page' : undefined}>{t('list.everyone')}</Link>
          <Link href={href({ who: 'POOL' })} className={chip} aria-current={current === 'POOL' ? 'page' : undefined}>{t('list.pool')}</Link>
          {collectors.map((c) => (
            <Link key={c.id} href={href({ who: c.id })} className={chip} aria-current={current === c.id ? 'page' : undefined}>{c.name}</Link>
          ))}
        </nav>
      )}
      <nav className="flex gap-2" aria-label={t('list.tabs')}>
        <Link href={href({ tab: 'TODO' })} className={chip} aria-current={tab === 'TODO' ? 'page' : undefined}>{t('list.todo', { count: list.counts.todo })}</Link>
        <Link href={href({ tab: 'DONE' })} className={chip} aria-current={tab === 'DONE' ? 'page' : undefined}>{t('list.done', { count: list.counts.done })}</Link>
      </nav>
      <ListCards
        showCollector={list.manager}
        log={log}
        bandLabels={risk.bands ? [...risk.bands.labels] : null}
        rows={list.rows.map((r) => ({
          id: r.id, customerId: r.customerId, customerName: r.customerName, customerCid: r.customerCid, mobile: r.mobile, collectorName: r.collectorName,
          overflow: r.overflow, loans: r.loans.map((l) => ({ id: l.id, subHead: l.subHead })), reason: r.reason, carried: r.carried,
          due: formatINR(r.duePaise), daysOverdue: r.daysOverdue, ltv: r.ltvBps === null ? null : formatBps(r.ltvBps), band: r.band, rank: r.rank, done: r.done, visitDue: r.visitDue,
        }))}
      />
    </div>
  );
}
