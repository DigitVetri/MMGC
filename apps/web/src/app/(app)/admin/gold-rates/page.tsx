import { getFormatter, getTranslations } from 'next-intl/server';
import { addDays, formatINR, todayIST } from '@mmgc/domain';
import { currentGoldRates, listGoldRates, pendingGoldRatesFor } from '@mmgc/lending';
import { can, getSetting } from '@mmgc/platform';
import { Badge, Card, CardBody, CardHeader, EmptyState, Money, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { DecideButtons, ProposeRateForm, RateChange } from './rate-forms';

export default async function GoldRatesPage() {
  const user = await requireUser({ permission: 'goldRate.propose' });
  const t = await getTranslations('goldRates');
  const format = await getFormatter();
  const db = getDb();
  const today = todayIST();
  const [purities, current, pendingForMe, history] = await Promise.all([
    getSetting(db, 'gold.purities'),
    currentGoldRates(db, today),
    pendingGoldRatesFor(db, user.actor),
    listGoldRates(db, { from: addDays(today, -30), to: addDays(today, 1) }),
  ]);
  const day = (date: string) => format.dateTime(new Date(`${date}T00:00:00+05:30`), { dateStyle: 'medium' });
  const label = (ppt: number) => purities.find((p) => p.ppt === ppt)?.label ?? String(ppt);
  const waiting = history.filter((r) => r.status === 'PROPOSED');
  const canApprove = can(user.roles, 'goldRate.approve');
  const tone = { PROPOSED: 'warn', APPROVED: 'ok', REJECTED: 'neutral' } as const;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <Card>
        <CardHeader title={t('today')} />
        <ul className="grid gap-px bg-line sm:grid-cols-3">
          {purities.map((p) => {
            const r = current.find((c) => c.purity === p.ppt);
            return (
              <li key={p.ppt} className="bg-surface px-4 py-3">
                <p className="text-xs uppercase tracking-wide text-muted">{p.label}</p>
                {r ? (
                  <>
                    <p className="text-xl font-semibold"><Money paise={r.ratePaisePerGram} /></p>
                    <p className="text-xs text-muted">{t('effectiveFrom', { date: day(r.rateDate) })}</p>
                  </>
                ) : (
                  <p className="text-sm text-muted">{t('notSet')}</p>
                )}
              </li>
            );
          })}
        </ul>
      </Card>

      <Card>
        <CardHeader title={t('pending')} />
        {waiting.length === 0 ? (
          <EmptyState title={t('noPending')} />
        ) : (
          <ul className="divide-y divide-line">
            {waiting.map((r) => {
              const mine = r.proposedBy === user.staff.id;
              const forMe = canApprove ? pendingForMe.find((p) => p.id === r.id) : undefined;
              return (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="space-y-1">
                    <p className="font-medium">{label(r.purity)} · <Money paise={r.ratePaisePerGram} /></p>
                    <p className="text-sm text-muted">
                      {day(r.rateDate)} · {t('proposedBy')} {r.proposedByName ?? '—'} · {format.relativeTime(r.proposedAt)}
                    </p>
                    {mine && <p className="text-sm text-warn-ink">{t('yourProposal')}</p>}
                    {/* The approver compares against the rate it would replace before deciding. */}
                    {forMe && <RateChange changeBps={forMe.changeBps} forApprover />}
                  </div>
                  {forMe && <DecideButtons id={r.id} purity={label(r.purity)} rate={formatINR(r.ratePaisePerGram)} />}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader title={t('propose')} />
        <CardBody><ProposeRateForm today={today} purities={purities} /></CardBody>
      </Card>

      <Card>
        <CardHeader title={t('history')} />
        {history.length === 0 ? (
          <EmptyState title={t('noHistory')} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-cards>
              <thead className="bg-sunken text-left text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2">{t('rateDate')}</th><th className="px-3 py-2">{t('purity')}</th>
                  <th className="px-3 py-2 text-right">{t('rate')}</th><th className="px-3 py-2">{t('status')}</th>
                  <th className="px-3 py-2">{t('proposedBy')}</th><th className="px-3 py-2">{t('decidedBy')}</th>
                </tr>
              </thead>
              <tbody>
                {history.map((r) => (
                  <tr key={r.id} className="border-t border-line">
                    <td data-label={t('rateDate')} className="px-3 py-2 tabular-nums">{day(r.rateDate)}</td>
                    <td data-label={t('purity')} className="px-3 py-2">{label(r.purity)}</td>
                    <td data-label={t('rate')} className="px-3 py-2 text-right"><Money paise={r.ratePaisePerGram} /></td>
                    <td data-label={t('status')} className="px-3 py-2"><Badge tone={tone[r.status]}>{t(r.status)}</Badge></td>
                    <td data-label={t('proposedBy')} className="px-3 py-2">{r.proposedByName ?? '—'}</td>
                    <td data-label={t('decidedBy')} className="px-3 py-2">{r.decidedByName ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
