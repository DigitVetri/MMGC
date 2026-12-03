import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Alert, Card, CardHeader, EmptyState, Money, PageHeader } from '@mmgc/ui';
import { todayIST } from '@mmgc/domain';
import { currentGoldRates, pendingGoldRatesFor } from '@mmgc/lending';
import { getSetting, listMyActionItems } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { landsOnField } from '@/nav';
import { GoldPositionCard } from './_home/gold-position-card';
import { MoneyAtRiskCard } from './_home/money-at-risk-card';
import { MarkDone } from './_home/mark-done';

export default async function HomePage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const user = await requireUser();
  // Stage 4: a field runner's home is the phone-first /field screen.
  if (landsOnField(user.roles)) redirect('/field');
  const t = await getTranslations('home');
  const tc = await getTranslations('common');
  const tAll = await getTranslations();
  const format = await getFormatter();
  const db = getDb();
  const [pending, items, rates, purities, { notice }] = await Promise.all([
    pendingGoldRatesFor(db, user.actor),
    listMyActionItems(db, user.actor),
    currentGoldRates(db, todayIST()),
    getSetting(db, 'gold.purities'),
    searchParams,
  ]);
  const labelFor = (ppt: number) => purities.find((p) => p.ppt === ppt)?.label ?? String(ppt);
  // Action item kind '<namespace>.<key>' is shown as '<namespace>.actionItems.<key>' from the owning track's messages.
  const itemText = (kind: string, params: Record<string, unknown>) => {
    const dot = kind.indexOf('.');
    const key = `${kind.slice(0, dot)}.actionItems.${kind.slice(dot + 1)}`;
    return tAll.has(key) ? tAll(key, params as Record<string, string | number>) : t('actionItemFallback');
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle', { name: user.staff.name })} />
      {notice === 'pinChanged' && <Alert tone="ok">{t('pinChanged')}</Alert>}
      {notice === 'totpOn' && <Alert tone="ok">{t('totpOn')}</Alert>}

      <Card>
        <CardHeader title={t('actionsTitle')} />
        {pending.length === 0 && items.length === 0 ? (
          <EmptyState title={t('nothingTitle')} body={t('nothingBody')} />
        ) : (
          <ul className="divide-y divide-line">
            {pending.map((p) => (
              <li key={p.id}>
                <Link href="/admin/gold-rates" className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-sunken">
                  <div>
                    <p className="font-medium">{t('goldRateWaiting', { purity: labelFor(p.purity) })}</p>
                    <p className="text-sm text-muted">
                      {t('proposedBy', { name: p.proposedByName ?? tc('system'), when: format.relativeTime(p.proposedAt) })}
                    </p>
                  </div>
                  <Money paise={p.ratePaisePerGram} className="font-semibold" />
                </Link>
              </li>
            ))}
            {items.map((i) => {
              const text = itemText(i.kind, i.params);
              return (
                <li key={i.id} className="flex items-center gap-2 pr-4 hover:bg-sunken">
                  <Link href={i.href ?? '/'} className="min-w-0 flex-1 px-4 py-3">
                    <p className="font-medium">{text}</p>
                    <p className="text-sm text-muted">
                      {i.dueAt ? t('itemDue', { when: format.relativeTime(i.dueAt) }) : format.relativeTime(i.createdAt)}
                    </p>
                  </Link>
                  {/* I5: alerts close when their condition clears; only reminders can be marked done by hand. */}
                  {i.manualDone && <MarkDone itemId={i.id} itemText={text} />}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {/* Stage 4 slot (track D). */}
      <GoldPositionCard actor={user.actor} />
      {/* Stage 5 (B): money at risk; Stage 6 moves it onto the dashboard. */}
      <MoneyAtRiskCard actor={user.actor} />

      <Card>
        <CardHeader title={t('ratesTitle')} />
        <ul className="grid gap-px bg-line sm:grid-cols-3">
          {purities.map((p) => {
            const r = rates.find((x) => x.purity === p.ppt);
            return (
              <li key={p.ppt} className="bg-surface px-4 py-3">
                <p className="text-xs uppercase tracking-wide text-muted">{p.label}</p>
                {r ? (
                  <p className="text-xl font-semibold text-ink">
                    <Money paise={r.ratePaisePerGram} /> <span className="text-sm font-normal text-muted">{t('perGram')}</span>
                  </p>
                ) : (
                  <p className="text-sm text-muted">{t('rateNotSet')}</p>
                )}
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}
