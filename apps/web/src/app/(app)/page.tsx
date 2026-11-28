import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Alert, Card, CardHeader, EmptyState, Money, PageHeader } from '@mmgc/ui';
import { todayIST } from '@mmgc/domain';
import { currentGoldRates, pendingGoldRatesFor } from '@mmgc/lending';
import { getSetting } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export default async function HomePage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const user = await requireUser();
  const t = await getTranslations('home');
  const tc = await getTranslations('common');
  const format = await getFormatter();
  const db = getDb();
  const [pending, rates, purities, { notice }] = await Promise.all([
    pendingGoldRatesFor(db, user.actor),
    currentGoldRates(db, todayIST()),
    getSetting(db, 'gold.purities'),
    searchParams,
  ]);
  const labelFor = (ppt: number) => purities.find((p) => p.ppt === ppt)?.label ?? String(ppt);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle', { name: user.staff.name })} />
      {notice === 'pinChanged' && <Alert tone="ok">{t('pinChanged')}</Alert>}
      {notice === 'totpOn' && <Alert tone="ok">{t('totpOn')}</Alert>}

      <Card>
        <CardHeader title={t('actionsTitle')} />
        {pending.length === 0 ? (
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
          </ul>
        )}
      </Card>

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
